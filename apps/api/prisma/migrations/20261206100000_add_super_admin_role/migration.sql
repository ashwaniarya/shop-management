-- AlterEnum: add SUPER_ADMIN to UserRole
ALTER TYPE "UserRole" ADD VALUE 'SUPER_ADMIN';

-- CreateIndex: enforce one active OWNER per shop (partial unique index)
-- Existing data: if duplicate active OWNERs exist, this index creation will fail.
-- The PR will document any conflicts found during deployment so the owner can resolve them.
CREATE UNIQUE INDEX "app_user_one_active_owner" ON "app_user"("shop_id", "role") WHERE ("role" = 'OWNER' AND "is_active" = true);
