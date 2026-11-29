-- Property expense / receipt / invoice ledger (additive, idempotent).
CREATE TABLE IF NOT EXISTS "property_expenses" (
  "id" TEXT NOT NULL,
  "propertyId" TEXT NOT NULL,
  "expenseDate" TIMESTAMP(3) NOT NULL,
  "vendor" TEXT,
  "category" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'CAPEX',
  "description" TEXT NOT NULL,
  "amount" DECIMAL(15,2) NOT NULL,
  "paymentMethod" TEXT,
  "reference" TEXT,
  "paidBy" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PAID',
  "receiptFileId" TEXT,
  "receiptUrl" TEXT,
  "source" TEXT,
  "notes" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "property_expenses_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "property_expenses_propertyId_idx" ON "property_expenses"("propertyId");
CREATE INDEX IF NOT EXISTS "property_expenses_propertyId_expenseDate_idx" ON "property_expenses"("propertyId", "expenseDate");
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'property_expenses_propertyId_fkey') THEN
    ALTER TABLE "property_expenses" ADD CONSTRAINT "property_expenses_propertyId_fkey"
      FOREIGN KEY ("propertyId") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
