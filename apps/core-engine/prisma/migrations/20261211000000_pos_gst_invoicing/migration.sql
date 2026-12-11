-- AlterTable SaleItem: add per-item GST and HSN metadata
ALTER TABLE "SaleItem"
  ADD COLUMN IF NOT EXISTS "name" TEXT,
  ADD COLUMN IF NOT EXISTS "hsn" TEXT,
  ADD COLUMN IF NOT EXISTS "taxRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "taxableValue" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "cgstAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "sgstAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "igstAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- CreateTable InvoiceCounter: atomic per-store financial-year sequential counter
CREATE TABLE IF NOT EXISTS "InvoiceCounter" (
  "id" TEXT NOT NULL,
  "storeId" TEXT NOT NULL,
  "financialYear" TEXT NOT NULL,
  "lastSeq" INTEGER NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "InvoiceCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable Invoice: GST-compliant invoice record linked 1:1 to Sale
CREATE TABLE IF NOT EXISTS "Invoice" (
  "id" TEXT NOT NULL,
  "invoiceNumber" TEXT NOT NULL,
  "financialYear" TEXT NOT NULL,
  "storeId" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "customerId" TEXT,
  "customerName" TEXT,
  "customerPhone" TEXT,
  "customerGstin" TEXT,
  "placeOfSupply" TEXT,
  "isInterState" BOOLEAN NOT NULL DEFAULT false,
  "storeName" TEXT NOT NULL,
  "storeGstin" TEXT,
  "subtotal" DOUBLE PRECISION NOT NULL,
  "cgstAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "sgstAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "igstAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "taxAmount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "grandTotal" DOUBLE PRECISION NOT NULL,
  "paymentMode" TEXT NOT NULL,
  "taxSummary" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id")
);

-- Unique & lookup indexes
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceCounter_storeId_financialYear_key" ON "InvoiceCounter"("storeId", "financialYear");
CREATE UNIQUE INDEX IF NOT EXISTS "Invoice_saleId_key" ON "Invoice"("saleId");
CREATE UNIQUE INDEX IF NOT EXISTS "Invoice_storeId_invoiceNumber_key" ON "Invoice"("storeId", "invoiceNumber");
CREATE INDEX IF NOT EXISTS "Invoice_storeId_createdAt_idx" ON "Invoice"("storeId", "createdAt");
CREATE INDEX IF NOT EXISTS "Invoice_customerId_idx" ON "Invoice"("customerId");

-- Foreign keys
ALTER TABLE "InvoiceCounter" ADD CONSTRAINT "InvoiceCounter_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;
