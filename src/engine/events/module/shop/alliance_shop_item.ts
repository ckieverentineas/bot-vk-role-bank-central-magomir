import { KeyboardBuilder } from "vk-io";
import prisma from "../prisma_client";
import { Remove_Alliance_Shop_Item } from "./alliance_shop_item_deletion";
import { answerTimeLimit, timer_text } from "../../../..";
import { Confirm_User_Success, Get_Url_Picture, Input_Number, Select_Alliance_Coin, Send_Message_Question, Send_Message_Smart } from "../../../core/helper";
import { AllianceCoin } from "@prisma/client";
import { ico_list } from "../data_center/icons_lib";
import { InventoryType } from "../data_center/standart";
import { Format_Expiration_Days } from "./inventory_expiration";

function Parse_Expiration_Days(rawValue: string): { valid: boolean; days: number | null } {
    const raw = String(rawValue ?? "").trim().toLowerCase().replace(/\s+/g, "");
    if (["нет", "0", "безсрока", "бессрочно"].includes(raw)) {
        return { valid: true, days: null };
    }

    const match = raw.match(/^(\d+)(д|дн|день|дня|дней|н|нед|неделя|недели|недель)?$/);
    if (!match) return { valid: false, days: null };

    const amount = Number(match[1]);
    const unit = match[2] ?? "д";
    const days = unit.startsWith("н") ? amount * 7 : amount;
    if (!Number.isInteger(days) || days <= 0 || days > 36500) {
        return { valid: false, days: null };
    }
    return { valid: true, days };
}

async function AllianceShopItem_Get(cursor: number, id_category: number) {
    const batchSize = 5;
    let counter = 0;
    let limiter = 0;
    let res: any[] = [];

    for (const item of await prisma.allianceShopItem.findMany({ where: { id_shop: id_category } })) {
        if ((cursor <= counter && batchSize + cursor >= counter) && limiter < batchSize) {
            res.push(item);
            limiter++;
        }
        counter++;
    }

    return res;
}

export async function AllianceShopItem_Printer(context: any, id_category: number) {
    const category = await prisma.allianceShopCategory.findFirst({ where: { id: id_category } });
    let item_tr = false;
    let cursor = 0;

    while (!item_tr) {
        const keyboard = new KeyboardBuilder();
        let event_logger = '';

        for await (const item of await AllianceShopItem_Get(cursor, id_category)) {
            keyboard.textButton({
                label: `🧳 ${item.id}-${item.name.slice(0, 30)}`,
                payload: { command: 'allianceshopitem_select', cursor, id_item: item.id },
                color: 'secondary'
            }).row()

            event_logger += `💬 ${item.id} - ${item.name}\n`;
        }

        if (cursor >= 5) {
            keyboard.textButton({ label: `↞`, payload: { command: 'allianceshopitem_first', cursor }, color: 'secondary' });
            keyboard.textButton({ label: `←`, payload: { command: 'allianceshopitem_back', cursor }, color: 'secondary' });
        }

        const item_counter = await prisma.allianceShopItem.count({ where: { id_shop: id_category } });
        if (5 + cursor < item_counter) {
            keyboard.textButton({ label: `→`, payload: { command: 'allianceshopitem_next', cursor }, color: 'secondary' });
            keyboard.textButton({ label: `↠`, payload: { command: 'allianceshopitem_last', cursor }, color: 'secondary' });
        }

        // Проверка на добавление row, если есть навигационные кнопки
        if (cursor >= 5 || 5 + cursor < item_counter) {
            keyboard.row();
        }

        keyboard.textButton({ label: `➕`, payload: { command: 'allianceshopitem_create', cursor }, color: 'positive' }).row()

        event_logger += `\n${1 + cursor} из ${item_counter}`;
        const attached = category?.image ? category?.image : null;
        const item_bt = await Send_Message_Question(context, `💎 Выберите товар для категории ${category?.name}:\n${event_logger}`, keyboard, attached ?? undefined);
        if (item_bt.exit) { return; }
        const config: any = {
            'allianceshopitem_select': AllianceShopItem_Select,
            'allianceshopitem_create': AllianceShopItem_Create,
            'allianceshopitem_next': AllianceShopItem_Next,
            'allianceshopitem_back': AllianceShopItem_Back,
            'allianceshopitem_first': AllianceShopItem_First,
            'allianceshopitem_last': AllianceShopItem_Last,
        };
        const ans = await config[item_bt.payload.command](context, item_bt.payload, category);
        cursor = ans?.cursor ?? cursor;
        item_tr = ans.stop ?? false;
    }
}

async function AllianceShopItem_First(context: any, data: any, category: any) {
    const res = { cursor: 0 };
    return res;
}

async function AllianceShopItem_Last(context: any, data: any, category: any) {
    const item_counter = await prisma.allianceShopItem.count({ where: { id_shop: category.id } });
    const lastCursor = Math.floor((item_counter - 1) / 5) * 5;
    const res = { cursor: lastCursor };
    return res;
}

async function AllianceShopItem_Create(context: any, data: any, category: any) {
    const res = { cursor: data.cursor };
    const categoryRecord = await prisma.allianceShopCategory.findFirst({ where: { id: category.id } });
    if (!categoryRecord) {
        await context.send("❌ Не удалось получить категорию товара.");
        return res;
    }

    const shop = await prisma.allianceShop.findFirst({
        where: { id: categoryRecord.id_alliance_shop }
    });
    if (!shop) {
        await context.send("❌ Не удалось получить магазин категории.");
        return res;
    }

    const templates = await prisma.allianceShopItemTemplate.findMany({
        where: { allianceId: shop.id_alliance },
        include: { coin: true },
        orderBy: [{ name: "asc" }, { id: "asc" }]
    });

    if (templates.length === 0) {
        return await AllianceShopItem_Create_Manual(context, data, category);
    }

    let templateCursor = 0;
    let selectedTemplateId: number | null = null;
    let useManualCreation = false;

    while (selectedTemplateId === null && !useManualCreation) {
        const pageTemplates = templates.slice(templateCursor, templateCursor + 5);
        const templateKeyboard = new KeyboardBuilder();

        for (const templateOption of pageTemplates) {
            templateKeyboard.textButton({
                label: `📋 ID ${templateOption.id}`,
                color: "secondary"
            }).row();
        }

        if (templateCursor > 0) {
            templateKeyboard.textButton({ label: "← Назад", color: "secondary" });
        }
        if (templateCursor + 5 < templates.length) {
            templateKeyboard.textButton({ label: "Далее →", color: "secondary" });
        }
        if (templateCursor > 0 || templateCursor + 5 < templates.length) {
            templateKeyboard.row();
        }
        templateKeyboard.textButton({ label: "✍️ Создать вручную", color: "positive" }).row();
        templateKeyboard.textButton({ label: "🔙 Отмена", color: "negative" }).oneTime();

        const pageDescription = pageTemplates
            .map((templateOption) => `📋 ${templateOption.id} — ${templateOption.name}`)
            .join("\n");

        const choice = await context.question(
            `🧩 Для этой ролевой настроены шаблоны товаров.\n` +
            `${pageDescription}\n\nВыберите шаблон или создайте товар вручную:`,
            { keyboard: templateKeyboard.oneTime(), answerTimeLimit, disableAutoBack: true }
        );

        if (choice.isTimeout) {
            await context.send("⏰ Время выбора шаблона истекло.");
            return res;
        }

        const choiceText = String(choice.text ?? "").trim();
        if (choiceText === "← Назад") {
            templateCursor = Math.max(0, templateCursor - 5);
            continue;
        }
        if (choiceText === "Далее →") {
            templateCursor = Math.min(Math.max(0, templates.length - 1), templateCursor + 5);
            continue;
        }
        if (choiceText === "✍️ Создать вручную") {
            useManualCreation = true;
            break;
        }
        if (choiceText === "🔙 Отмена" || /^(назад|отмена)$/i.test(choiceText)) {
            await context.send("Создание товара отменено.");
            return res;
        }

        const templateMatch = choiceText.match(/^📋\s*ID\s*(\d+)$/i);
        if (templateMatch) {
            const parsedTemplateId = Number(templateMatch[1]);
            if (!Number.isInteger(parsedTemplateId) || !templates.some((entry) => entry.id === parsedTemplateId)) {
                await context.send("❌ Шаблон не найден. Выберите его из списка.");
                continue;
            }
            selectedTemplateId = parsedTemplateId;
            break;
        }

        await context.send("❌ Выберите шаблон кнопкой, создайте товар вручную или отмените операцию.");
    }

    if (useManualCreation) {
        return await AllianceShopItem_Create_Manual(context, data, category);
    }

    const templateId = Number(selectedTemplateId);
    const template = await prisma.allianceShopItemTemplate.findFirst({
        where: { id: templateId, allianceId: shop.id_alliance },
        include: { coin: true }
    });

    if (!template || template.coin?.id_alliance !== shop.id_alliance) {
        await context.send("❌ Шаблон или его валюта не найдены в этой ролевой.");
        return res;
    }

    const itemNameAnswer = await context.question(
        `📋 Шаблон: «${template.name}»\nВведите название создаваемого товара:`,
        timer_text
    );
    if (itemNameAnswer.isTimeout) {
        await context.send("⏰ Время ввода названия товара истекло.");
        return res;
    }

    const itemName = String(itemNameAnswer.text ?? "").trim();
    if (!itemName || itemName.length > 200) {
        await context.send("❌ Название товара должно содержать от 1 до 200 символов.");
        return res;
    }

    const descriptionAnswer = await context.question("📝 Введите описание товара:", timer_text);
    if (descriptionAnswer.isTimeout) return res;
    const description = String(descriptionAnswer.text ?? "").trim();

    let image: string | null = null;
    if (template.askImage) {
        const imageAnswer = await context.question(
            `🖼 Вставьте ссылку на изображение товара или напишите «нет»:`,
            timer_text
        );
        if (imageAnswer.isTimeout) return res;
        const rawImage = String(imageAnswer.text ?? "").trim();
        if (rawImage && rawImage.toLowerCase() !== "нет") {
            image = Get_Url_Picture(rawImage) ?? null;
            if (!image) {
                await context.send("❌ Не удалось распознать изображение. Товар не создан.");
                return res;
            }
        }
    }

    const newPrice = await Input_Number(context, `Введите цену для товара «${itemName}»`, true);
    if (newPrice === false) return res;

    // Лимит берётся из шаблона, повторно спрашивать его при создании товара не нужно.
    const limit = template.limitEnabled ? template.limit : 0;
    const limit_tr = Boolean(template.limitEnabled);

    let bundleItems: number[] = [];
    if (template.isBundle) {
        const selectedBundleItems = await Collect_Template_Bundle_Items(context, Number(shop.id_alliance));
        if (!selectedBundleItems) return res;
        bundleItems = selectedBundleItems;
    }

    const createdItem = await prisma.allianceShopItem.create({
        data: {
            name: itemName,
            description,
            image,
            price: Number(newPrice),
            id_shop: category.id,
            id_coin: template.coinId,
            limit,
            limit_tr,
            inventory_tr: template.inventoryEnabled,
            expirationDays: template.expirationDays,
            isBundle: template.isBundle,
            bundleItems: template.isBundle ? JSON.stringify(bundleItems) : null
        }
    });

    await Send_Message_Smart(
        context,
        `"Конфигурация товаров магазина" --> добавлен товар по шаблону «${template.name}»: ${createdItem.id}-${createdItem.name}`,
        "admin_solo"
    );
    await context.send(
        `✅ Товар «${createdItem.name}» создан по шаблону «${template.name}».\n` +
        `${template.coin.smile} Цена: ${Number(newPrice)} ${template.coin.name}\n` +
        `📦 Лимит: ${limit_tr ? limit : "без лимита"}\n` +
        `🎒 В инвентарь: ${template.inventoryEnabled ? "да" : "нет"}\n` +
        `⌛ Срок годности: ${Format_Expiration_Days(template.expirationDays)}\n` +
        `🧩 Набор: ${template.isBundle ? "да" : "нет"}`
    );

    return res;
}

async function Collect_Template_Bundle_Items(context: any, allianceId: number): Promise<number[] | null> {
    const allianceCategories = await prisma.allianceShopCategory.findMany({
        where: { Alliance_Shop: { id_alliance: allianceId } },
        select: { id: true }
    });
    const categoryIds = allianceCategories.map((entry: any) => entry.id);
    if (categoryIds.length === 0) {
        await context.send("❌ В ролевой нет категорий магазина для состава набора.");
        return null;
    }

    const allItems = await prisma.allianceShopItem.findMany({
        where: { id_shop: { in: categoryIds }, hidden: false },
        select: { id: true, name: true, id_shop: true }
    });
    if (allItems.length === 0) {
        await context.send("❌ В ролевой пока нет товаров, из которых можно собрать набор.");
        return null;
    }

    const bundleInput = await context.question(
        "🧩 Введите ID товаров для набора через пробел или запятую.\nПример: 371 372 373",
        timer_text
    );
    if (bundleInput.isTimeout) return null;

    const rawIds = String(bundleInput.text ?? "").trim().split(/[\s,;]+/).filter(Boolean);
    const bundleItems = rawIds.map((value: string) => Number(value));
    if (!bundleItems.length || bundleItems.some((id: number) => !Number.isSafeInteger(id) || id <= 0)) {
        await context.send("❌ Укажите корректные положительные ID товаров. Набор не создан.");
        return null;
    }
    if (new Set(bundleItems).size !== bundleItems.length) {
        await context.send("❌ Один и тот же товар указан несколько раз. Набор не создан.");
        return null;
    }

    const existingItems = allItems.filter((item: any) => bundleItems.includes(item.id));
    if (existingItems.length !== bundleItems.length) {
        const foundIds = new Set(existingItems.map((item: any) => item.id));
        const missingIds = bundleItems.filter((id: number) => !foundIds.has(id));
        await context.send(`❌ Товары с ID ${missingIds.join(", ")} не найдены в этой ролевой.`);
        return null;
    }

    const preview = existingItems.map((item: any) => `• ${item.id} — ${item.name}`).join("\n");
    const confirmBundle = await Confirm_User_Success(context, `создать набор из этих товаров?\n\n${preview}`);
    await context.send(confirmBundle.text);
    if (!confirmBundle.status) return null;

    return bundleItems;
}

async function AllianceShopItem_Create_Manual(context: any, data: any, category: any) {
    const res = { cursor: data.cursor };
    let name_loc = null;
    let desc = '';
    let image_url = '';
    let limit = 0;
    let limit_tr = false;
    let isBundle = false;
    let bundleItems: number[] = [];

    const name = await context.question(`🔖 Введите название товара:`, timer_text);
    if (name.isTimeout) return res;
    name_loc = name.text;

    const description = await context.question(`📝 Введите описание товара:`, timer_text);
    if (description.isTimeout) return res;
    desc = description.text;

    const imageUrl = await context.question(`📷 Вставьте только ссылку на изображение (или "нет"):`, timer_text);
    if (imageUrl.isTimeout) return res;
    image_url = imageUrl.text.toLowerCase() === 'нет' ? '' : Get_Url_Picture(imageUrl.text) ?? '';

    const alli_shop_cat = await prisma.allianceShopCategory.findFirst({ where: { id: category.id } })
    if (!alli_shop_cat) { return }
    const alli_shop = await prisma.allianceShop.findFirst({ where: { id: alli_shop_cat.id_alliance_shop } })
    if (!alli_shop) { return }
    
    const selectedCoinId = await Select_Alliance_Coin(context, Number(alli_shop.id_alliance));
    const id_coin = selectedCoinId
    const newPrice = await Input_Number(context, `Введите цену для товара "${name_loc}"`, true)
    if (!newPrice) { return res }

    // Вопрос 1: Лимитный?
    const confirm: { status: boolean, text: string } = await Confirm_User_Success(context, `сделать товар лимитным?`);
    await context.send(confirm.text);
    if (confirm.status) {
        limit_tr = true;
        const limitInput = await context.question(`🔢 Укажите лимит товара:`, timer_text);
        if (limitInput.isTimeout) return res;
        limit = parseInt(limitInput.text) || 0;
    }

    // [!] Вопрос 2: Это набор?
    const isBundleConfirm = await Confirm_User_Success(context, `сделать этот товар набором из других товаров?`);
    await context.send(isBundleConfirm.text);
        
    if (isBundleConfirm.status) {
        // [!] Ищем по ВСЕМУ АЛЬЯНСУ (все магазины, все категории)
        const allItems = await prisma.allianceShopItem.findMany({
            where: { 
                hidden: false,
                // Находим все товары, которые принадлежат магазинам этого альянса
                id_shop: {
                    in: await prisma.allianceShopCategory.findMany({
                        where: {
                            Alliance_Shop: {
                                id_alliance: alli_shop.id_alliance
                            }
                        },
                        select: { id: true }
                    }).then(cats => cats.map(c => c.id))
                }
            },
            select: { id: true, name: true, id_shop: true }
        });
        
        if (allItems.length === 0) {
            await context.send(`ℹ️ В альянсе пока нет товаров для создания набора.\nНабор не создан, товар сохранен как обычный.`);
            isBundle = false;
        } else {
            isBundle = true;
            
            const bundleInput = await context.question(
                `🧷 Введите ID товаров для набора через пробел:\n` +
                `💡 Товары могут быть из разных магазинов и категорий\n` +
                `Пример: 371 372 373`,
                timer_text
            );
            
            if (bundleInput.isTimeout) return res;
            
            bundleItems = bundleInput.text.trim().split(/\s+/)
                .map((id: string) => parseInt(id))
                .filter((id: number) => !isNaN(id) && id > 0);
            
            if (bundleItems.length === 0) {
                await context.send(`❌ Не указаны ID товаров. Набор не создан.`);
                isBundle = false;
            } else {
                // Проверяем существование товаров по ВСЕМУ АЛЬЯНСУ
                const existingItems = await prisma.allianceShopItem.findMany({
                    where: { 
                        id: { in: bundleItems },
                        hidden: false,
                        id_shop: {
                            in: await prisma.allianceShopCategory.findMany({
                                where: {
                                    Alliance_Shop: {
                                        id_alliance: alli_shop.id_alliance
                                    }
                                },
                                select: { id: true }
                            }).then(cats => cats.map(c => c.id))
                        }
                    }
                });
                
                if (existingItems.length !== bundleItems.length) {
                    const foundIds = existingItems.map(i => i.id);
                    const missingIds = bundleItems.filter(id => !foundIds.includes(id));
                    await context.send(`❌ Товары с ID ${missingIds.join(', ')} не найдены в альянсе.`);
                    isBundle = false;
                } else {
                    let bundlePreview = `📦 Состав набора:\n`;
                    for (const item of existingItems) {
                        const shop = await prisma.allianceShop.findFirst({
                            where: {
                                Shop_category: { some: { id: item.id_shop } }
                            }
                        });
                        bundlePreview += `  ✅ ${item.id} - ${item.name} (${shop?.name || 'Без магазина'})\n`;
                    }
                    
                    const confirmBundle = await Confirm_User_Success(context, `создать набор из этих товаров?\n\n${bundlePreview}`);
                    if (!confirmBundle.status) {
                        await context.send(`❌ Создание набора отменено.`);
                        isBundle = false;
                    }
                }
            }
        }
    }

    // Вопрос 3: Добавлять в инвентарь?
    const confirm1: { status: boolean, text: string } = await Confirm_User_Success(context, `добавлять товар в инвентарь пользователя при покупке?`);
    await context.send(confirm1.text);
    const inventory_tr = confirm1.status ? true : false

    const expirationConfirm: { status: boolean, text: string } = await Confirm_User_Success(context, `установить срок годности для товара?`);
    await context.send(expirationConfirm.text);
    let expirationDays: number | null = null;
    if (expirationConfirm.status) {
        const expirationInput = await context.question(
            `⌛ Введите срок годности: например 14д или 2н.\n` +
            `Доступны дни (д) и недели (н). Введите 0, чтобы оставить без срока.`,
            timer_text
        );
        if (expirationInput.isTimeout) return res;
        const parsedExpiration = Parse_Expiration_Days(expirationInput.text);
        if (!parsedExpiration.valid) {
            await context.send(`❌ Некорректный срок. Используйте формат 14д или 2н.`);
            return res;
        }
        expirationDays = parsedExpiration.days;
    }
    
    // Создание товара
    if (name_loc) {
        const item_cr = await prisma.allianceShopItem.create({
            data: {
                name: name_loc,
                description: desc,
                image: image_url,
                price: newPrice,
                id_shop: category.id,
                id_coin: id_coin ?? 0,
                limit: limit,
                limit_tr: limit_tr,
                inventory_tr: inventory_tr,
                expirationDays,
                isBundle: isBundle,
                bundleItems: isBundle ? JSON.stringify(bundleItems) : null
            }
        });
        await Send_Message_Smart(context, `"Конфигурация товаров магазина" -->  добавлен новый товар: ${item_cr.id}-${item_cr.name}`, 'admin_solo')
    }

    return res;
}

async function AllianceShopItem_Delete(context: any, data: any, category: any) {
    const res = { cursor: data.cursor };
    const item = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item) return res;

    const action = await context.question(
        `Как убрать товар «${item.name}»?`,
        {
            keyboard: new KeyboardBuilder()
                .textButton({ label: 'Только из магазина', payload: { command: 'item_hide_keep_inventory' }, color: 'secondary' }).row()
                .textButton({ label: 'Из магазина и инвентарей', payload: { command: 'item_delete_everywhere' }, color: 'negative' }).row()
                .textButton({ label: 'Отмена', payload: { command: 'item_delete_cancel' }, color: 'primary' })
                .inline().oneTime(),
            answerTimeLimit
        }
    );
    if (action.isTimeout || action.payload?.command === 'item_delete_cancel') return res;
    if (!['item_hide_keep_inventory', 'item_delete_everywhere'].includes(action.payload?.command)) return res;

    const removeCopies = action.payload.command === 'item_delete_everywhere';
    const confirm = await Confirm_User_Success(
        context,
        removeCopies
            ? `удалить товар «${item.name}» из магазина и убрать все его копии из инвентарей игроков?`
            : `убрать товар «${item.name}» из магазина, сохранив его копии в инвентарях игроков?`
    );
    if (!confirm.status) return res;

    const result = await Remove_Alliance_Shop_Item(item.id, removeCopies);
    if (removeCopies) {
        await Send_Message_Smart(context, `"Конфигурация товаров магазина" --> удалён товар ${result.item.id}-${result.item.name}; удалено копий из инвентарей: ${result.removedCopyCount}`, 'admin_solo');
        await context.send(`✅ Товар и его копии удалены. Удалено из инвентарей: ${result.removedCopyCount}.`);
    } else {
        await Send_Message_Smart(context, `"Конфигурация товаров магазина" --> скрыт товар ${result.item.id}-${result.item.name}; копии в инвентарях сохранены: ${result.retainedCopyCount}`, 'admin_solo');
        await context.send(`✅ Товар убран из магазина, копии в инвентарях сохранены: ${result.retainedCopyCount}.`);
    }

    return res;
}

async function AllianceShopItem_Next(context: any, data: any, category: any) {
    const res = { cursor: data.cursor + 5 };
    return res;
}

async function AllianceShopItem_Back(context: any, data: any, category: any) {
    const res = { cursor: data.cursor - 5 };
    return res;
}

async function AllianceShopItem_Select(context: any, data: any, category: any) {
    const res = { cursor: data.cursor };

    while (true) {
        const item_check = await prisma.allianceShopItem.findFirst({ 
            where: { id: data.id_item } 
        });
        if (!item_check) { 
            await context.send(`❌ Товар не найден.`);
            return res; 
        }
        
        const alli_shop_cat = await prisma.allianceShopCategory.findFirst({ 
            where: { id: category.id } 
        })
        if (!alli_shop_cat) { return res }
        
        const alli_shop = await prisma.allianceShop.findFirst({ 
            where: { id: alli_shop_cat.id_alliance_shop } 
        })
        if (!alli_shop) { return res }
        
        const coin_get: AllianceCoin | null = await prisma.allianceCoin.findFirst({ 
            where: { id_alliance: Number(alli_shop.id_alliance), id: item_check.id_coin } 
        })
        
        let text = `🛍 Просмотр товара: ${item_check.name}\n\n` +
            `🧾 ID: ${item_check.id}\n` +
            `${coin_get?.smile ?? '💰'} Стоимость [${coin_get?.name ?? ''}]: ${item_check.price}\n` +
            `📜 Описание: ${item_check.description || 'Нет описания'}\n` +
            `📍 Магазин: ${alli_shop?.name || 'Неизвестный магазин'}\n` +
            `📁 Категория: ${alli_shop_cat?.name || 'Без категории'}\n` +
            `${item_check.limit_tr ? `📦 Количество товаров: ${item_check.limit}` : '♾️ Количество товаров: безлимит'}\n` +
            `🔊 Товар ${item_check.hidden ? 'недоступен' : 'доступен'} к покупке пользователям\n` +
            `👜 Покупка ${item_check.inventory_tr ? 'попадет' : 'не попадет'} в ваш инвентарь\n` +
            `⌛ Срок годности: ${Format_Expiration_Days(item_check.expirationDays)}\n`
        
        text += `\n⚙ Выберите действие:`;
        
        const keyboard = new KeyboardBuilder()
            .textButton({ label: '✏ Название', payload: { command: 'allianceshopitem_edit_name', id_item: item_check.id }, color: 'secondary' })
            .textButton({ label: '🖼 Картинка', payload: { command: 'allianceshopitem_edit_image', id_item: item_check.id }, color: 'secondary' }).row()
            .textButton({ label: '📉 Лимит', payload: { command: 'allianceshopitem_edit_limit', id_item: item_check.id }, color: 'secondary' })
            .textButton({ label: '📜 Описание', payload: { command: 'allianceshopitem_edit_description', id_item: item_check.id }, color: 'secondary' }).row()
            .textButton({ label: '💰 Цена', payload: { command: 'allianceshopitem_edit_price', id_item: item_check.id }, color: 'secondary' })
            .textButton({ label: '💱 Валюта', payload: { command: 'allianceshopitem_edit_coin', id_item: item_check.id }, color: 'secondary' }).row()
            .textButton({ label: '📊 Статистика', payload: { command: 'allianceshopitem_view_stats', id_item: item_check.id }, color: 'secondary' })
            .textButton({ label: '👜 Инвентарь', payload: { command: 'allianceshopitem_edit_inventory_put', id_item: item_check.id }, color: 'secondary' })
            .textButton({ label: '⌛ Срок годности', payload: { command: 'allianceshopitem_edit_expiration', id_item: item_check.id }, color: 'secondary' }).row()
        
        // [!] Если товар является набором - показываем кнопки управления набором
        if (item_check.isBundle) {
            keyboard.textButton({ 
                label: '👀 Набор', 
                payload: { command: 'allianceshopitem_view_bundle', id_item: item_check.id }, 
                color: 'secondary' 
            })
            .textButton({ 
                label: '✏️ Товары набора', 
                payload: { command: 'allianceshopitem_edit_bundle', id_item: item_check.id }, 
                color: 'secondary' 
            }).row()
        }
        
        keyboard.textButton({ 
            label: '⛔ Удалить', 
            payload: { command: 'allianceshopitem_delete', id_item: item_check.id }, 
            color: 'negative' 
        })
        .textButton({ 
            label: '🚫 Скрыть', 
            payload: { command: 'allianceshopitem_hide', id_item: item_check.id }, 
            color: 'negative' 
        })
        
        const attached = item_check.image ? item_check.image : null;
        const item_bt = await Send_Message_Question(context, `${text}`, keyboard, attached ?? undefined);
        if (item_bt.exit) { return res; }
        
        const config: any = {
            'allianceshopitem_delete': AllianceShopItem_Delete,
            'allianceshopitem_edit_name': AllianceShopItem_Edit_Name,
            'allianceshopitem_edit_image': AllianceShopItem_Edit_Image,
            'allianceshopitem_edit_limit': AllianceShopItem_Edit_Limit,
            'allianceshopitem_view_stats': AllianceShopItem_View_Stats,
            'allianceshopitem_hide': AllianceShopItem_Hide,
            'allianceshopitem_edit_description': AllianceShopItem_Edit_Description,
            'allianceshopitem_edit_price': AllianceShopItem_Edit_Price,
            'allianceshopitem_edit_coin': AllianceShopItem_Edit_Coin,
            'allianceshopitem_edit_inventory_put': AllianceShopItem_Edit_Inventory_Put,
            'allianceshopitem_edit_expiration': AllianceShopItem_Edit_Expiration,
            'allianceshopitem_view_bundle': AllianceShopItem_View_Bundle,
            'allianceshopitem_edit_bundle': AllianceShopItem_Edit_Bundle
        };

        if (item_bt.payload?.command in config) {
            await config[item_bt.payload.command](context, item_bt.payload, category);
        }
    }

    return res;
}

async function AllianceShopItem_View_Bundle(context: any, data: any) {
    const item = await prisma.allianceShopItem.findFirst({ 
        where: { id: data.id_item } 
    });
    if (!item || !item.bundleItems) {
        await context.send(`❌ Набор не найден.`);
        return;
    }
    
    const bundleItemIds = JSON.parse(item.bundleItems);
    const bundleItems = await prisma.allianceShopItem.findMany({
        where: { id: { in: bundleItemIds } }
    });
    
    if (bundleItems.length === 0) {
        await context.send(`❌ В наборе нет товаров.`);
        return;
    }
    
    let text = `📦 Состав набора "${item.name}":\n\n`;
    for (const bundleItem of bundleItems) {
        text += `  ✅ ${bundleItem.id} - ${bundleItem.name}\n`;
    }
    
    await context.send(text);
}

async function AllianceShopItem_Edit_Bundle(context: any, data: any) {
    const item = await prisma.allianceShopItem.findFirst({ 
        where: { id: data.id_item } 
    });
    if (!item) {
        await context.send(`❌ Товар не найден.`);
        return;
    }
    
    // Получаем все товары этой категории (не скрытые)
    const itemsInCategory = await prisma.allianceShopItem.findMany({
        where: { id_shop: item.id_shop, hidden: false },
        select: { id: true, name: true }
    });
    
    if (itemsInCategory.length === 0) {
        await context.send(`❌ В категории нет товаров для набора.`);
        return;
    }
    
    // Показываем текущий состав
    let currentText = `📦 Текущий состав набора "${item.name}":\n`;
    if (item.bundleItems) {
        const currentIds = JSON.parse(item.bundleItems);
        const currentItems = await prisma.allianceShopItem.findMany({
            where: { id: { in: currentIds } }
        });
        if (currentItems.length > 0) {
            for (const ci of currentItems) {
                currentText += `  ✅ ${ci.id} - ${ci.name}\n`;
            }
        } else {
            currentText += `  ❌ Набор пуст\n`;
        }
    } else {
        currentText += `  ❌ Набор пуст\n`;
    }
    await context.send(currentText);
    
    // Показываем доступные товары (кратко)
    await context.send(`📋 В категории доступно ${itemsInCategory.length} товаров.`);
    
    const bundleInput = await context.question(
        `🧷 Введите ID товаров для набора через пробел:\n` +
        `💡 Чтобы посмотреть ID товаров, откройте категорию в магазине.\n` +
        `💡 Чтобы очистить набор - введите 0\n` +
        `Пример: 371 372 373`,
        timer_text
    );
    
    if (bundleInput.isTimeout) return;
    
    let newBundleItems: number[] = [];
    
    if (bundleInput.text.trim() !== '0') {
        newBundleItems = bundleInput.text.trim().split(/\s+/)
            .map((id: string) => parseInt(id))
            .filter((id: number) => !isNaN(id) && id > 0);
        
        if (newBundleItems.length === 0) {
            await context.send(`❌ Не указаны ID товаров.`);
            return;
        }
        
        // Проверяем существование товаров
        const existingItems = await prisma.allianceShopItem.findMany({
            where: { 
                id: { in: newBundleItems },
                id_shop: item.id_shop,
                hidden: false 
            }
        });
        
        if (existingItems.length !== newBundleItems.length) {
            const foundIds = existingItems.map((i: any) => i.id);
            const missingIds = newBundleItems.filter((id: number) => !foundIds.includes(id));
            await context.send(`❌ Товары с ID ${missingIds.join(', ')} не найдены в этой категории.`);
            return;
        }
    }
    
    // Подтверждение
    let preview = `📦 Новый состав набора:\n`;
    if (newBundleItems.length > 0) {
        const previewItems = await prisma.allianceShopItem.findMany({
            where: { id: { in: newBundleItems } }
        });
        for (const pi of previewItems) {
            preview += `  ✅ ${pi.id} - ${pi.name}\n`;
        }
    } else {
        preview += `  ❌ Набор будет очищен\n`;
    }
    
    const confirm = await Confirm_User_Success(context, `обновить состав набора?\n\n${preview}`);
    if (!confirm.status) {
        await context.send(`❌ Редактирование отменено.`);
        return;
    }
    
    // Обновляем набор
    await prisma.allianceShopItem.update({
        where: { id: item.id },
        data: { 
            bundleItems: newBundleItems.length > 0 ? JSON.stringify(newBundleItems) : null,
            isBundle: newBundleItems.length > 0
        }
    });
    
    await Send_Message_Smart(
        context, 
        `"Конфигурация товаров магазина" --> обновлен состав набора: ${item.id}-${item.name}`, 
        'admin_solo'
    );
    await context.send(`✅ Состав набора обновлен!`);
}

async function AllianceShopItem_Edit_Name(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item_check = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item_check) return res;

    const newName = await context.question(`🧷 Введите новое название для "${item_check.name}":`, timer_text);
    if (newName.isTimeout || !newName.text) return res;

    const item_name = await prisma.allianceShopItem.update({
        where: { id: item_check.id },
        data: { name: newName.text }
    });
    await Send_Message_Smart(context, `"Конфигурация товаров магазина" -->  изменено название товара: ${item_check.id}-${item_check.name} -> ${item_name.id}-${item_name.name}`, 'admin_solo')
    return res;
}

async function AllianceShopItem_Edit_Image(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item_check = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item_check) return res;

    const newImage = await context.question(`📷 Вставьте ссылку на новое изображение или "нет":`, timer_text);
    if (newImage.isTimeout) return res;
    const imageUrl = newImage.text.toLowerCase() === 'нет' ? '' : Get_Url_Picture(newImage.text) ?? '';

    const item_image = await prisma.allianceShopItem.update({ where: { id: item_check.id }, data: { image: imageUrl } });
    await Send_Message_Smart(context, `"Конфигурация товаров магазина" -->  изменено изображение товара [${item_check.id}-${item_check.name}]: https://vk.com/${item_check.image} -> https://vk.com/${item_image?.image}`, 'admin_solo')
    return res;
}

async function AllianceShopItem_Edit_Limit(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item_check = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item_check) return res;
    let limit = item_check?.limit
    let limit_tr = false

    const confirm: { status: boolean, text: string } = await Confirm_User_Success(context, `сделать товар лимитным, сейчас [${item_check.limit_tr ? 'лимит' : 'безлимит'}]?`);
    await context.send(confirm.text);
    if (confirm.status) {
        limit_tr = true;
        const limitInput = await context.question(`🔢 Укажите лимит товара, сейчас [${item_check.limit}]:`, timer_text);
        if (limitInput.isTimeout) return res;
        limit = parseInt(limitInput.text) || 0;
    }
    const item_limit = await prisma.allianceShopItem.update({ where: { id: item_check.id }, data: { limit_tr: limit_tr, limit: limit } });
    await Send_Message_Smart(context, `"Конфигурация товаров магазина" -->  изменен лимит товара [${item_limit.id}-${item_limit.name}]: ${item_check.limit_tr ? `количество товаров ${item_check.limit}` : 'безлимит'} -> ${item_limit.limit_tr ? `количество товаров ${item_limit.limit}` : 'безлимит'}`, 'admin_solo')
    return res;
}

async function AllianceShopItem_View_Stats(context: any, data: any) {
    const res = { cursor: data.cursor };
    const purchases = await prisma.inventory.count({
        where: { id_item: data.id_item, type: InventoryType.ITEM_SHOP_ALLIANCE }
    });

    const item = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item) return res;

    const statsText = `📈 Статистика товара "${item.name}"\n🛒 Куплено: ${purchases} раз(а)\n📦 Осталось: ${item.limit_tr ? item.limit : '∞ Безлимит'}`;

    await context.send(statsText);
    return res;
}

async function AllianceShopItem_Hide(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item) return res;

    const confirm = await Confirm_User_Success(context, `скрыть товар "${item.name}"?`);
    await context.send(confirm.text);
    if (!confirm.status) return res;

    const item_hidden = await prisma.allianceShopItem.update({ where: { id: item.id }, data: { hidden: item.hidden ? false : true } });
    if (item_hidden) { await Send_Message_Smart(context, `"Конфигурация товаров магазина" -->  ${item_hidden.hidden ? 'недоступен' : 'доступен'} к покупке товар: ${item_hidden.id}-${item_hidden.name}`, 'admin_solo') }

    return res;
}
async function AllianceShopItem_Edit_Inventory_Put(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item) return res;
    const confirm: { status: boolean, text: string } = await Confirm_User_Success(context, `добавлять товар "${item.name}" в инвентарь пользователя, сейчас [${item.inventory_tr ? 'добавляется' : 'не добавляется'}]?`);
    await context.send(confirm.text);
    const inventory_tr = confirm.status ? true : false
    const item_inventory_tr = await prisma.allianceShopItem.update({ where: { id: item.id }, data: { inventory_tr: inventory_tr } });
    if (item_inventory_tr) { await Send_Message_Smart(context, `"Конфигурация товаров магазина" -->  изменено добавление товара [${item_inventory_tr.id}-${item_inventory_tr.name}] в инвентарь покупателя: ${item.inventory_tr ? 'добавляется' : 'не добавляется'} --> ${item_inventory_tr.inventory_tr ? 'добавляется' : 'не добавляется'}`, 'admin_solo') }
    return res;
}
async function AllianceShopItem_Edit_Expiration(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item) return res;

    const answer = await context.question(
        `⌛ Текущий срок годности: ${Format_Expiration_Days(item.expirationDays)}\n` +
        `Введите новый срок: 14д или 2н. Введите «нет» или 0, чтобы отключить срок годности.`,
        timer_text
    );
    if (answer.isTimeout) return res;

    const parsed = Parse_Expiration_Days(answer.text);
    if (!parsed.valid) {
        await context.send("❌ Некорректный формат. Пример: 14д или 2н.");
        return res;
    }

    const updated = await prisma.allianceShopItem.update({
        where: { id: item.id },
        data: { expirationDays: parsed.days }
    });

    await Send_Message_Smart(
        context,
        `Изменён срок годности товара ${updated.id}-${updated.name}: ${Format_Expiration_Days(item.expirationDays)} → ${Format_Expiration_Days(updated.expirationDays)}`,
        'admin_solo'
    );
    await context.send(`✅ Срок годности обновлён: ${Format_Expiration_Days(updated.expirationDays)}.`);
    return res;
}

async function AllianceShopItem_Edit_Description(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item) return res;

    const newDescription = await context.question(
        `📝 Введите новое описание для "${item.name}"\n(текст или "нет"):\n\n${item.description || 'Нет описания'}`,
        timer_text
    );

    if (newDescription.isTimeout) return res;

    const updatedDesc = await prisma.allianceShopItem.update({
        where: { id: item.id },
        data: { description: newDescription.text.toLowerCase() === 'нет' ? '' : newDescription.text }
    });

    await Send_Message_Smart(context, `"Конфигурация товаров магазина" --> обновлено описание товара [${updatedDesc.id}-${updatedDesc.name}]: ${item.description || 'было пустым'} → ${updatedDesc.description || 'стало пустым'}`, 'admin_solo');
    
    return res;
}

async function AllianceShopItem_Edit_Price(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item) return res;
    const coin_get = await prisma.allianceCoin.findFirst({ where: { id: item.id_coin } })
    const newPrice = await Input_Number(context, `Введите новую цену для "${item.name}". Cтарая цена: ${item.price}${coin_get?.smile}`, true)
    if (!newPrice) { return res }
    const updated = await prisma.allianceShopItem.update({
        where: { id: item.id },
        data: { price: newPrice }
    });
    await Send_Message_Smart(context, `"Конфигурация товаров магазина" --> изменена цена товара: ${item.price} → ${updated.price} (${item.name})`, 'admin_solo');
    return res;
}

async function AllianceShopItem_Edit_Coin(context: any, data: any) {
    const res = { cursor: data.cursor };
    const item_check = await prisma.allianceShopItem.findFirst({ where: { id: data.id_item } });
    if (!item_check) { 
        await context.send(`❌ Не удалось получить данные о товаре`);
        return res;
    }
    const item_category_check = await prisma.allianceShopCategory.findFirst({ where: { id: item_check?.id_shop } })
    if (!item_category_check) { 
        await context.send(`❌ Не удалось получить данные о категории товара`);
        return res;
    }
    const item_shop_check = await prisma.allianceShop.findFirst({ where: { id: item_category_check?.id_alliance_shop } })
    if (!item_shop_check) { 
        await context.send(`❌ Не удалось получить данные о магазине товара`);
        return res;
    }
    const item_alliance_check = await prisma.alliance.findFirst({ where: { id: item_shop_check?.id_alliance } })
    if (!item_alliance_check) { 
        await context.send(`❌ Не удалось получить данные об альянсе товара`);
        return res;
    }

    const id_alliance = item_alliance_check.id;

    // Вызываем твою универсальную функцию выбора валюты
    const selectedCoinId = await Select_Alliance_Coin(context, id_alliance);
    if (!selectedCoinId) {
        await context.send(`${ico_list['warn'].ico} Выбор валюты прерван.`);
        return res;
    }
    const coin_get_old = await prisma.allianceCoin.findFirst({ where: { id: item_check.id_coin } })
    const coin_get = await prisma.allianceCoin.findFirst({ where: { id: selectedCoinId } })
    // Обновляем товар
    const updatedItem = await prisma.allianceShopItem.update({
        where: { id: item_check.id },
        data: {
            id_coin: selectedCoinId
        }
    });
    await Send_Message_Smart(context, `"Конфигурация товаров магазина" --> изменена валюта товара [${item_check.id}-${item_check.name}]: ${item_check.id_coin}-${coin_get_old?.name} → ${updatedItem.id_coin}-${coin_get?.name}`, 'admin_solo');

    //await context.send(`${ico_list['success'].ico} Валюта товара обновлена на ID: ${selectedCoinId}`);

    return res;
}



