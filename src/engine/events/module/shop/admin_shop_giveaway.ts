import { KeyboardBuilder } from "vk-io";
import { answerTimeLimit, timer_text } from "../../../..";
import prisma from "../prisma_client";
import { Confirm_User_Success, Input_Number, Send_Message } from "../../../core/helper";
import { isAdmin } from "../../../core/permissions";
import { InventoryType } from "../data_center/standart";
import { Calculate_Item_Expiry } from "./inventory_expiration";

const MAX_MASS_RECIPIENTS = 50;
const MAX_MASS_ITEMS = 500;

/** Free shop giveaway for one or several characters. */
export async function Give_Shop_Item_Free(
    context: any,
    item: any,
    category: any,
    shop: any,
    alliance: any,
    adminUser: any
): Promise<void> {
    if (!(await isAdmin(adminUser))) {
        await context.send(`❌ Бесплатная выдача доступна только системным администраторам.`);
        return;
    }

    const modeKeyboard = new KeyboardBuilder()
        .textButton({ label: "👤 Одному UID", payload: { command: "shop_gift_single" }, color: "positive" })
        .textButton({ label: "👥 Нескольким UID", payload: { command: "shop_gift_mass" }, color: "secondary" })
        .inline()
        .oneTime();

    const modeAnswer = await context.question(
        `🎁 Бесплатная выдача товара «${item.name}»\nВыберите получателей:`,
        { keyboard: modeKeyboard, answerTimeLimit }
    );

    if (modeAnswer.isTimeout) {
        await context.send(`⏰ Время выбора истекло.`);
        return;
    }

    if (modeAnswer.payload?.command === "shop_gift_single") {
        await giveToSingleRecipient(context, item, category, shop, alliance, adminUser);
        return;
    }

    if (modeAnswer.payload?.command === "shop_gift_mass") {
        await giveToMultipleRecipients(context, item, category, shop, alliance, adminUser);
        return;
    }

    await context.send(`❌ Бесплатная выдача отменена.`);
}

async function giveToSingleRecipient(
    context: any,
    item: any,
    category: any,
    shop: any,
    alliance: any,
    adminUser: any
): Promise<void> {
    const targetUid = await Input_Number(
        context,
        `🎁 Бесплатная выдача товара «${item.name}»\nВведите UID персонажа-получателя:`,
        false
    );
    if (targetUid === false) return;

    const target = await prisma.user.findFirst({
        where: { id: Number(targetUid), id_alliance: alliance.id }
    });
    if (!target) {
        await context.send(`❌ Персонаж с UID ${targetUid} не найден в этой ролевой.`);
        return;
    }

    const countValue = await Input_Number(
        context,
        `Введите количество товара «${item.name}» для бесплатной выдачи. ${item.limit_tr ? `Остаток магазина: ${item.limit}.` : "Товар без складского лимита."}`,
        false,
        9
    );
    if (countValue === false || !Number.isInteger(Number(countValue)) || Number(countValue) <= 0) {
        await context.send(`❌ Количество должно быть положительным целым числом.`);
        return;
    }

    const count = Number(countValue);
    if (item.limit_tr && item.limit < count) {
        await context.send(`❌ На складе только ${item.limit} шт. Запрошено: ${count}.`);
        return;
    }

    const destinationKeyboard = new KeyboardBuilder()
        .textButton({ label: "📁 Сундук категории", payload: { command: "shop_gift_category_chest" }, color: "positive" })
        .textButton({ label: "🎒 Выбрать сундук", payload: { command: "shop_gift_choose_chest" }, color: "secondary" })
        .inline()
        .oneTime();

    const destinationAnswer = await context.question(
        `🎒 Куда положить «${item.name}» для ${target.name}?`,
        { keyboard: destinationKeyboard, answerTimeLimit }
    );
    if (destinationAnswer.isTimeout) {
        await context.send(`⏰ Время выбора сундука истекло.`);
        return;
    }

    let chest: any = null;
    if (destinationAnswer.payload?.command === "shop_gift_category_chest") {
        const binding = await prisma.categoryChest.findFirst({
            where: { id_category: category.id },
            include: { chest: true }
        });
        if (binding?.chest && binding.chest.id_alliance === target.id_alliance) {
            chest = binding.chest;
        }
    } else if (destinationAnswer.payload?.command === "shop_gift_choose_chest") {
        const chests = await prisma.allianceChest.findMany({
            where: { id_alliance: target.id_alliance ?? 0 },
            orderBy: [{ id_parent: "asc" }, { order: "asc" }, { id: "asc" }]
        });
        if (chests.length === 0) {
            await context.send(`❌ У персонажа пока нет сундуков.`);
            return;
        }

        const chestList = chests.map((entry: any) =>
            `${entry.id_parent ? "  ↳ " : "🎒 "}[${entry.id}] ${entry.name}`
        ).join("\n");
        const chestId = await Input_Number(
            context,
            `Выберите сундук для ${target.name}, введя его ID:\n\n${chestList}`,
            false
        );
        if (chestId === false) return;
        chest = chests.find((entry: any) => entry.id === Number(chestId)) ?? null;
        if (!chest) {
            await context.send(`❌ Сундук с ID ${chestId} не найден.`);
            return;
        }
    } else {
        await context.send(`❌ Выбор места хранения отменён.`);
        return;
    }

    if (!chest) {
        chest = await prisma.allianceChest.findFirst({
            where: { id_alliance: target.id_alliance ?? 0, name: "Основное", id_parent: null }
        });
        if (!chest) {
            chest = await prisma.allianceChest.create({
                data: { name: "Основное", id_alliance: target.id_alliance ?? 0, id_parent: null, order: 0 }
            });
        }
    }

    const purchaseDate = new Date();
    const expiresAt = Calculate_Item_Expiry(purchaseDate, item.expirationDays);
    const comment = `Бесплатная выдача из магазина «${shop.name}» администратором ${adminUser.name} (UID: ${adminUser.id})`;

    try {
        await prisma.$transaction(async (tx: any) => {
            const currentItem = await tx.allianceShopItem.findFirst({ where: { id: item.id } });
            if (!currentItem) throw new Error("Товар больше не существует.");

            if (currentItem.limit_tr) {
                const stockUpdate = await tx.allianceShopItem.updateMany({
                    where: { id: item.id, limit: { gte: count } },
                    data: { limit: { decrement: count } }
                });
                if (stockUpdate.count !== 1) {
                    throw new Error("Недостаточно товара на складе: остаток изменился во время выдачи.");
                }
            }

            for (let i = 0; i < count; i++) {
                const inventoryItem = await tx.inventory.create({
                    data: {
                        id_user: target.id,
                        id_item: item.id,
                        type: InventoryType.ITEM_SHOP_ALLIANCE,
                        comment,
                        purchaseDate,
                        expiresAt
                    }
                });
                await tx.chestItemLink.create({
                    data: { id_chest: chest.id, id_inventory: inventoryItem.id }
                });
            }
        });
    } catch (error: any) {
        await context.send(`❌ Бесплатная выдача не выполнена: ${error?.message ?? error}`);
        return;
    }

    await Send_Message(
        target.idvk,
        `🎁 Вам бесплатно выдали товар из магазина «${shop.name}»!\n` +
        `📦 Предмет: «${item.name}» × ${count}\n` +
        `🎒 Сундук: ${chest.name}\n` +
        (expiresAt ? `⌛ Годен до: ${expiresAt.toLocaleString("ru-RU")}\n` : "")
    );

    const logMessage =
        `🎁 Бесплатная выдача товара из магазина\n` +
        `👤 Получатель: @id${target.idvk}(${target.name}) (UID: ${target.id})\n` +
        `🛍 Магазин: «${shop.name}» / категория «${category.name}»\n` +
        `📦 Товар: «${item.name}» × ${count}\n` +
        `🎒 Сундук: ${chest.name}\n` +
        `🗿 Инициатор: @id${adminUser.idvk}(${adminUser.name}) (UID: ${adminUser.id})`;

    if (alliance.id_chat_shop && alliance.id_chat_shop > 0) {
        await Send_Message(alliance.id_chat_shop, logMessage);
    }

    const updatedItem = item.limit_tr
        ? await prisma.allianceShopItem.findFirst({ where: { id: item.id }, select: { limit: true } })
        : null;

    await context.send(
        `✅ Выдано: «${item.name}» × ${count} → ${target.name}, сундук «${chest.name}».` +
        (item.limit_tr ? `\n📦 Остаток магазина: ${updatedItem?.limit ?? "не удалось получить"}` : "")
    );
}

async function giveToMultipleRecipients(
    context: any,
    item: any,
    category: any,
    shop: any,
    alliance: any,
    adminUser: any
): Promise<void> {
    const allocationAnswer = await context.question(
        `👥 Массовая бесплатная выдача «${item.name}»\n` +
        `Одним сообщением введите пары UID-КОЛИЧЕСТВО. Никаких дополнительных вопросов по каждому персонажу не будет.\n\n` +
        `Пример:\n2-3\n4-7\n15-1\n\n` +
        `Можно также в одну строку: 2-3 4-7 15-1.\n` +
        `Максимум получателей: ${MAX_MASS_RECIPIENTS}; максимум предметов суммарно: ${MAX_MASS_ITEMS}.`,
        timer_text
    );

    if (allocationAnswer.isTimeout) {
        await context.send(`⏰ Время ввода списка истекло.`);
        return;
    }

    const rawEntries = String(allocationAnswer.text ?? "").trim().split(/[\s,;]+/).filter(Boolean);
    if (rawEntries.length === 0) {
        await context.send(`❌ Список пуст. Используйте формат UID-КОЛИЧЕСТВО, например 123-3.`);
        return;
    }
    if (rawEntries.length > MAX_MASS_RECIPIENTS) {
        await context.send(`❌ За одну операцию можно указать не более ${MAX_MASS_RECIPIENTS} получателей.`);
        return;
    }

    const allocations: Array<{ uid: number; count: number }> = [];
    for (const rawEntry of rawEntries) {
        const match = rawEntry.match(/^(\d+)-(\d+)$/);
        if (!match) {
            await context.send(
                `❌ Некорректная запись «${rawEntry}».\n` +
                `Каждая пара должна иметь формат UID-КОЛИЧЕСТВО, например 123-3.`
            );
            return;
        }

        const uid = Number(match[1]);
        const count = Number(match[2]);
        if (!Number.isSafeInteger(uid) || uid <= 0 || !Number.isSafeInteger(count) || count <= 0) {
            await context.send(`❌ В записи «${rawEntry}» UID и количество должны быть положительными целыми числами.`);
            return;
        }
        allocations.push({ uid, count });
    }

    const seenUids = new Set<number>();
    const duplicateUids = new Set<number>();
    for (const { uid } of allocations) {
        if (seenUids.has(uid)) duplicateUids.add(uid);
        else seenUids.add(uid);
    }
    if (duplicateUids.size > 0) {
        await context.send(
            `❌ UID не должны повторяться: ${Array.from(duplicateUids).join(", ")}.\n` +
            `Для каждого персонажа укажите одну пару UID-КОЛИЧЕСТВО.`
        );
        return;
    }

    const totalItems = allocations.reduce((sum, entry) => sum + entry.count, 0);
    if (!Number.isSafeInteger(totalItems) || totalItems > MAX_MASS_ITEMS) {
        await context.send(
            `❌ Массовая выдача ограничена ${MAX_MASS_ITEMS} экземплярами за одну операцию. ` +
            `По введённому списку требуется: ${totalItems}. Выдача не выполнена.`
        );
        return;
    }

    const requestedIds = allocations.map(({ uid }) => uid);
    const recipients = await prisma.user.findMany({
        where: {
            id: { in: requestedIds },
            id_alliance: alliance.id
        },
        orderBy: { id: "asc" }
    });

    const recipientById = new Map<number, any>(recipients.map((user: any) => [user.id, user]));
    const unavailableIds = requestedIds.filter((uid) => !recipientById.has(uid));
    if (unavailableIds.length > 0) {
        await context.send(
            `❌ Эти UID не найдены в текущей ролевой: ${unavailableIds.join(", ")}.\n` +
            `Ничего не выдано. Проверьте список и повторите операцию.`
        );
        return;
    }

    const recipientEntries: Array<{ recipient: any; count: number }> = allocations.map(({ uid, count }) => ({
        recipient: recipientById.get(uid),
        count
    }));
    const deliveryEntries = recipientEntries;

    const currentItem = await prisma.allianceShopItem.findFirst({ where: { id: item.id } });
    if (!currentItem || currentItem.id_shop !== category.id) {
        await context.send(`❌ Товар больше не найден в выбранной категории.`);
        return;
    }
    if (currentItem.limit_tr && currentItem.limit < totalItems) {
        await context.send(
            `❌ На складе только ${currentItem.limit} шт., а для массовой выдачи требуется ${totalItems}. ` +
            `Ничего не выдано.`
        );
        return;
    }

    // Destination is selected automatically: category chest when configured,
    // otherwise the recipient alliance's default "Основное" chest.
    const categoryBinding = await prisma.categoryChest.findFirst({
        where: { id_category: category.id },
        include: { chest: true }
    });
    const boundChest = categoryBinding?.chest && categoryBinding.chest.id_alliance === alliance.id
        ? categoryBinding.chest
        : null;
    const destinationLabel = boundChest?.name ?? "Основное";

    const distributionSummary = recipientEntries
        .map(({ recipient, count }) => `• ${recipient.name} (UID ${recipient.id}): × ${count}`)
        .join("\n");
    const confirmation = await Confirm_User_Success(
        context,
        `выдать товар «${currentItem.name}» по списку:\n\n${distributionSummary}\n\n` +
        `📦 Всего экземпляров: ${totalItems}\n` +
        `👥 Получателей: ${deliveryEntries.length}\n` +
        `🎒 Сундук: «${destinationLabel}»`,
        false
    );
    if (!confirmation?.status) {
        await context.send(`❌ Массовая выдача отменена. Ничего не выдано.`);
        return;
    }

    const purchaseDate = new Date();
    const expiresAt = Calculate_Item_Expiry(purchaseDate, currentItem.expirationDays);
    const comment =
        `Массовая бесплатная выдача из магазина «${shop.name}» ` +
        `администратором ${adminUser.name} (UID: ${adminUser.id})`;

    let resultChestName = "Основное";
    try {
        await prisma.$transaction(async (tx: any) => {
            const transactionItem = await tx.allianceShopItem.findFirst({ where: { id: item.id } });
            if (!transactionItem || transactionItem.id_shop !== category.id) {
                throw new Error("Товар или категория изменились во время выдачи.");
            }

            const currentRecipients = await tx.user.findMany({
                where: {
                    id: { in: deliveryEntries.map(({ recipient }) => recipient.id) },
                    id_alliance: alliance.id
                },
                select: { id: true }
            });
            if (currentRecipients.length !== deliveryEntries.length) {
                throw new Error("Один или несколько получателей больше не состоят в этой ролевой.");
            }

            if (transactionItem.limit_tr) {
                const stockUpdate = await tx.allianceShopItem.updateMany({
                    where: { id: item.id, limit: { gte: totalItems } },
                    data: { limit: { decrement: totalItems } }
                });
                if (stockUpdate.count !== 1) {
                    throw new Error("Недостаточно товара на складе: остаток изменился во время выдачи.");
                }
            }

            let chestId: number;
            if (boundChest) {
                chestId = boundChest.id;
                resultChestName = boundChest.name;
            } else {
                let mainChest = await tx.allianceChest.findFirst({
                    where: { id_alliance: alliance.id, name: "Основное", id_parent: null }
                });
                if (!mainChest) {
                    mainChest = await tx.allianceChest.create({
                        data: {
                            name: "Основное",
                            id_alliance: alliance.id,
                            id_parent: null,
                            order: 0
                        }
                    });
                }
                chestId = mainChest.id;
                resultChestName = mainChest.name;
            }

            for (const { recipient, count } of deliveryEntries) {
                for (let index = 0; index < count; index++) {
                    const inventoryItem = await tx.inventory.create({
                        data: {
                            id_user: recipient.id,
                            id_item: transactionItem.id,
                            type: InventoryType.ITEM_SHOP_ALLIANCE,
                            comment,
                            purchaseDate,
                            expiresAt
                        }
                    });
                    await tx.chestItemLink.create({
                        data: {
                            id_chest: chestId,
                            id_inventory: inventoryItem.id
                        }
                    });
                }
            }
        }, { timeout: 30_000 });
    } catch (error: any) {
        await context.send(`❌ Массовая выдача не выполнена: ${error?.message ?? error}\nСклад и инвентари не изменены.`);
        return;
    }

    let notificationFailures = 0;
    for (const { recipient, count } of deliveryEntries) {
        try {
            await Send_Message(
                recipient.idvk,
                `🎁 Вам бесплатно выдали товар из магазина «${shop.name}»!\n` +
                `📦 Предмет: «${currentItem.name}» × ${count}\n` +
                `🎒 Сундук: ${resultChestName}\n` +
                (expiresAt ? `⌛ Годен до: ${expiresAt.toLocaleString("ru-RU")}\n` : "")
            );
        } catch (error) {
            notificationFailures++;
            console.error(`Не удалось отправить уведомление о массовой выдаче UID ${recipient.id}:`, error);
        }
    }

    const recipientsSummary = deliveryEntries
        .slice(0, 20)
        .map(({ recipient, count }) => `• ${recipient.name} — UID ${recipient.id}: × ${count}`)
        .join("\n");
    const omittedRecipients = deliveryEntries.length > 20
        ? `\n…и ещё ${deliveryEntries.length - 20} получателей`
        : "";

    const logMessage =
        `🎁 Массовая бесплатная выдача товара из магазина\n` +
        `🛍 Магазин: «${shop.name}» / категория «${category.name}»\n` +
        `📦 Товар: «${currentItem.name}»\n` +
        `📦 Всего выдано: ${totalItems}\n` +
        `🎒 Сундук: ${resultChestName}\n` +
        `👥 Получатели (${deliveryEntries.length}):\n${recipientsSummary}${omittedRecipients}\n` +
        `🗿 Инициатор: @id${adminUser.idvk}(${adminUser.name}) (UID: ${adminUser.id})`;

    if (alliance.id_chat_shop && alliance.id_chat_shop > 0) {
        await Send_Message(alliance.id_chat_shop, logMessage);
    }

    const updatedItem = currentItem.limit_tr
        ? await prisma.allianceShopItem.findFirst({
            where: { id: currentItem.id },
            select: { limit: true }
        })
        : null;

    await context.send(
        `✅ Массовая выдача завершена.\n` +
        `📦 Товаров выдано: ${totalItems}\n` +
        `👥 Получателей: ${deliveryEntries.length}\n` +
        `🎒 Сундук: ${resultChestName}\n` +
        `📋 Распределение:\n${recipientsSummary}${omittedRecipients}\n` +
        (currentItem.limit_tr ? `📦 Остаток магазина: ${updatedItem?.limit ?? "не удалось получить"}\n` : "") +
        (notificationFailures > 0 ? `⚠️ Не удалось отправить уведомления: ${notificationFailures}. Выдача выполнена.` : "")
    );
}
