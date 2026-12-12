import { db } from '../firebase';
import { writeBatch, doc, collection, query, where, getDocs, serverTimestamp, increment } from 'firebase/firestore';
import { ParsedTransaction } from '../types';
import { isDemoStore, logDemoTransaction } from './demoLedgerStore';

export const logTransaction = async (storeId: string, parsed: ParsedTransaction) => {
  if (isDemoStore(storeId)) {
    return logDemoTransaction(parsed, storeId);
  }

  const batch = writeBatch(db);
  const storeRef = doc(db, 'stores', storeId);
  const transactionsRef = collection(storeRef, 'transactions');
  const customersRef = collection(storeRef, 'customers');

  const customerName = parsed.customerName?.trim() || '';
  const itemsText =
    ('items' in parsed && parsed.items?.trim()) ||
    parsed.description?.trim() ||
    (parsed.type === 'payment'
      ? 'Udhaar payment received'
      : parsed.type === 'udhaar'
        ? 'Credit purchase'
        : 'Store sale');
  const descriptionText = parsed.description?.trim() || itemsText;
  const now = Date.now();
  const formattedDate = new Date(now).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  let customerId = '';

  if (customerName) {
    // Find or create customer
    const q = query(customersRef, where('name', '==', customerName));
    const querySnapshot = await getDocs(q);
    
    let customerRef;
    if (!querySnapshot.empty) {
      customerRef = doc(customersRef, querySnapshot.docs[0].id);
      customerId = customerRef.id;
      batch.update(customerRef, {
        balance: increment(parsed.type === 'udhaar' ? parsed.amount : parsed.type === 'payment' ? -parsed.amount : 0),
        lastTransactionAt: serverTimestamp(),
        lastSeen: formattedDate,
      });
    } else {
      customerRef = doc(customersRef);
      customerId = customerRef.id;
      batch.set(customerRef, {
        storeId,
        name: customerName,
        phone: '',
        totalLTV: parsed.type === 'sale' ? parsed.amount : 0,
        balance: parsed.type === 'udhaar' ? parsed.amount : parsed.type === 'payment' ? -parsed.amount : 0,
        lastTransactionAt: serverTimestamp(),
        lastSeen: formattedDate,
      });
    }
  }

  const newTxRef = doc(transactionsRef);
  const txRecord = {
    storeId,
    customerId,
    customerName,
    type: parsed.type,
    amount: parsed.amount,
    items: itemsText,
    description: descriptionText,
    date: formattedDate,
    timestamp: now,
    createdAt: serverTimestamp(),
  };
  batch.set(newTxRef, txRecord);

  // Update store totals
  batch.update(storeRef, {
    totalSales: increment(parsed.type === 'sale' ? parsed.amount : 0),
    totalUdhaar: increment(parsed.type === 'udhaar' ? parsed.amount : parsed.type === 'payment' ? -parsed.amount : 0)
  });

  await batch.commit();
  return { id: newTxRef.id, ...txRecord };
};
