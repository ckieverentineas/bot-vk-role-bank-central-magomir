-- CreateTable
CREATE TABLE "AllianceShopItemTemplate" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "allianceId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "image" TEXT,
    "price" REAL NOT NULL DEFAULT 0,
    "coinId" INTEGER NOT NULL,
    "limit" INTEGER NOT NULL DEFAULT 0,
    "limitEnabled" BOOLEAN NOT NULL DEFAULT false,
    "inventoryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "expirationDays" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AllianceShopItemTemplate_allianceId_fkey" FOREIGN KEY ("allianceId") REFERENCES "Alliance" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AllianceShopItemTemplate_coinId_fkey" FOREIGN KEY ("coinId") REFERENCES "AllianceCoin" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "AllianceShopItemTemplate_allianceId_idx" ON "AllianceShopItemTemplate"("allianceId");

-- CreateIndex
CREATE INDEX "AllianceShopItemTemplate_coinId_idx" ON "AllianceShopItemTemplate"("coinId");

-- CreateIndex
CREATE UNIQUE INDEX "AllianceShopItemTemplate_allianceId_name_key" ON "AllianceShopItemTemplate"("allianceId", "name");
