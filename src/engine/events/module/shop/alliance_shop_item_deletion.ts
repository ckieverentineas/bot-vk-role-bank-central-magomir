import prisma from "../prisma_client";
import { InventoryType } from "../data_center/standart";

/** Hides the catalog entry or removes it together with all issued copies. */
export async function Remove_Alliance_Shop_Item(itemId: number, removeCopies: boolean) {
    return await prisma.$transaction(async (tx) => {
        const inventoryWhere = {
            id_item: itemId,
            type: InventoryType.ITEM_SHOP_ALLIANCE
        };

        if (removeCopies) {
            const removedCopies = await tx.inventory.deleteMany({ where: inventoryWhere });
            const item = await tx.allianceShopItem.delete({ where: { id: itemId } });
            return { item, removedCopyCount: removedCopies.count, retainedCopyCount: 0 };
        }

        const retainedCopyCount = await tx.inventory.count({ where: inventoryWhere });
        const item = await tx.allianceShopItem.update({
            where: { id: itemId },
            data: { hidden: true }
        });
        return { item, removedCopyCount: 0, retainedCopyCount };
    });
}
