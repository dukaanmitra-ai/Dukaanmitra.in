
import { db } from "../firebase";
import { 
  collection, 
  addDoc, 
  query, 
  where, 
  getDocs, 
  doc, 
  getDoc,
  updateDoc, 
  serverTimestamp,
  type Firestore
} from "firebase/firestore";
import { MemoryNode } from "../types";

export function getShopMemoryCollectionPaths(shopId: string) {
  const cleanShopId = shopId.trim();
  if (!cleanShopId) {
    throw new Error("shopId is required for tenant-scoped graph memory.");
  }
  return {
    nodesPath: `shops/${cleanShopId}/memory_nodes`,
    relationsPath: `shops/${cleanShopId}/memory_relations`,
  };
}

export const memoryService = {
  // Extract and store memory triplets from text under tenant-scoped shops/{shopId}/memory_*
  async remember(
    shopId: string,
    entityName: string,
    type: MemoryNode['type'],
    relationship: string,
    targetEntityName: string,
    _properties: Record<string, unknown> = {},
    firestoreDb: Firestore = db
  ) {
    try {
      const cleanShopId = shopId.trim();
      if (!cleanShopId) return false;

      // 1. Find or create source node
      const sourceNode = await this.getOrCreateNode(cleanShopId, entityName, type, firestoreDb);
      
      // 2. Find or create target node (usually general or specific)
      const targetNode = await this.getOrCreateNode(cleanShopId, targetEntityName, 'preference', firestoreDb);

      // 3. Create or update relation under shops/{shopId}/memory_relations
      const relationsRef = collection(firestoreDb, 'shops', cleanShopId, 'memory_relations');
      const q = query(
        relationsRef, 
        where('sourceId', '==', sourceNode.id),
        where('targetId', '==', targetNode.id),
        where('relationship', '==', relationship)
      );
      
      const existingRel = await getDocs(q);
      if (existingRel.empty) {
        await addDoc(relationsRef, {
          shop_id: cleanShopId,
          storeId: cleanShopId,
          sourceId: sourceNode.id,
          targetId: targetNode.id,
          relationship,
          strength: 1,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });
      } else {
        const relDoc = existingRel.docs[0];
        await updateDoc(doc(firestoreDb, 'shops', cleanShopId, 'memory_relations', relDoc.id), {
          strength: (relDoc.data().strength || 1) + 1,
          updatedAt: serverTimestamp()
        });
      }
      
      return true;
    } catch (error) {
      console.error("Memory error:", error);
      return false;
    }
  },

  async getOrCreateNode(
    shopId: string,
    entity: string,
    type: MemoryNode['type'],
    firestoreDb: Firestore = db
  ): Promise<MemoryNode> {
    const cleanShopId = shopId.trim();
    const nodesRef = collection(firestoreDb, 'shops', cleanShopId, 'memory_nodes');
    const q = query(nodesRef, where('entity', '==', entity.toLowerCase()));
    const existing = await getDocs(q);

    if (!existing.empty) {
      const data = existing.docs[0].data();
      return { id: existing.docs[0].id, ...data } as MemoryNode;
    }

    const newNode = {
      shop_id: cleanShopId,
      storeId: cleanShopId,
      entity: entity.toLowerCase(),
      type,
      properties: {},
      lastUpdated: new Date().toISOString()
    };
    
    const docRef = await addDoc(nodesRef, newNode);
    return { id: docRef.id, ...newNode };
  },

  // Retrieve relevant semantic triplets for a customer scoped to shops/{shopId}
  async getContext(
    shopId: string,
    entityName: string,
    firestoreDb: Firestore = db
  ): Promise<string[]> {
    try {
      const cleanShopId = shopId.trim();
      if (!cleanShopId) return [];

      const nodesRef = collection(firestoreDb, 'shops', cleanShopId, 'memory_nodes');
      const qNode = query(nodesRef, where('entity', '==', entityName.toLowerCase()));
      const nodeRes = await getDocs(qNode);
      
      if (nodeRes.empty) return [];

      const nodeId = nodeRes.docs[0].id;
      const relsRef = collection(firestoreDb, 'shops', cleanShopId, 'memory_relations');
      const qRel = query(relsRef, where('sourceId', '==', nodeId));
      const relRes = await getDocs(qRel);

      const triplets: string[] = [];
      for (const relDoc of relRes.docs) {
        const relData = relDoc.data();
        const targetSnap = await getDoc(
          doc(firestoreDb, 'shops', cleanShopId, 'memory_nodes', relData.targetId)
        );
        if (targetSnap.exists()) {
          const targetData = targetSnap.data();
          triplets.push(`${entityName} ${relData.relationship} ${targetData.entity}`);
        }
      }
      
      return triplets;
    } catch (err) {
       console.error("Context retrieval error:", err);
       return [];
    }
  }
};
