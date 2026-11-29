-- Loan balances carry the date they were last verified.
ALTER TABLE "property_loans" ADD COLUMN IF NOT EXISTS "balanceAsOf" TIMESTAMP(3);
