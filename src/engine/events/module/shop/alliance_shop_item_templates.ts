import { KeyboardBuilder } from "vk-io";
import { answerTimeLimit } from "../../../..";
import { hasPermission, isAdmin } from "../../../core/permissions";
import { Main_Menu_Admin_Init } from "../../contoller";
import { Person_Get } from "../person/person";
import prisma from "../prisma_client";
import { Format_Expiration_Days, Parse_Expiration_Days } from "./inventory_expiration";

const TEMPLATE_PAGE_SIZE = 4;
const COIN_PAGE_SIZE = 4;

type TemplateDraft = {
    name: string;
    coinId: number;
    coinName: string;
    coinSmile: string;
    inventoryEnabled: boolean;
    limitEnabled: boolean;
    limit: number;
    expirationDays: number | null;
    isBundle: boolean;
    askImage: boolean;
};

/**
 * Template management uses text buttons without callback payloads.
 * This keeps every choice inside the active QuestionManager question.
 */
export async function Shop_Item_Templates_Menu(context: any): Promise<void> {
    if (typeof context?.question !== "function") {
        await context.send("❌ Откройте настройки шаблонов командой ⚙ !товары настроить в личном сообщении.");
        return;
    }

    const user = await Person_Get(context);
    if (!user) {
        await context.send("❌ Сначала выберите персонажа.");
        return;
    }

    if (!(await isAdmin(user)) && !(await hasPermission(user, "canManageShops"))) {
        await context.send("❌ У вас нет прав на настройку шаблонов товаров.");
        return;
    }

    const allianceId = Number(user.id_alliance ?? 0);
    if (allianceId <= 0) {
        await context.send("❌ Для шаблонов товаров персонаж должен состоять в ролевой.");
        return;
    }

    let cursor = 0;
    while (true) {
        const templates = await prisma.allianceShopItemTemplate.findMany({
            where: { allianceId },
            include: { coin: true },
            orderBy: [{ name: "asc" }, { id: "asc" }]
        });

        const pageCount = Math.max(1, Math.ceil(templates.length / TEMPLATE_PAGE_SIZE));
        const currentPage = Math.min(Math.floor(cursor / TEMPLATE_PAGE_SIZE), pageCount - 1);
        cursor = currentPage * TEMPLATE_PAGE_SIZE;
        const pageTemplates = templates.slice(cursor, cursor + TEMPLATE_PAGE_SIZE);

        const keyboard = new KeyboardBuilder();
        keyboard.textButton({ label: "➕ Создать шаблон", color: "positive" }).row();
        for (const template of pageTemplates) {
            keyboard.textButton({ label: `📋 ID ${template.id}`, color: "secondary" }).row();
        }
        if (cursor > 0) keyboard.textButton({ label: "← Назад", color: "secondary" });
        if (cursor + TEMPLATE_PAGE_SIZE < templates.length) keyboard.textButton({ label: "Далее →", color: "secondary" });
        keyboard.textButton({ label: "🔙 Выйти", color: "negative" }).oneTime();

        const details = templates.length > 0
            ? pageTemplates.map((template) =>
                `📋 ${template.id} — ${template.name}\n` +
                `   ${template.coin?.smile ?? "💰"} ${template.coin?.name ?? "валюта не найдена"} · ` +
                `${template.inventoryEnabled ? "в инвентарь" : "без инвентаря"} · ` +
                `${template.limitEnabled ? `лимит ${template.limit}` : "без лимита"} · ` +
                `${Format_Expiration_Days(template.expirationDays)} · ` +
                `${template.isBundle ? "набор" : "обычный товар"} · ` +
                `${template.askImage ? "спрашивать изображение" : "без изображения"}`
            ).join("\n\n")
            : "Шаблонов пока нет. Создайте первый шаблон.";

        const answer = await askText(
            context,
            `🧩 Шаблоны товаров\n` +
            `Шаблоны общие для этой ролевой и задают параметры создания товара.\n\n` +
            `${details}\n\n` +
            `Выберите шаблон или создайте новый:`,
            keyboard
        );
        if (answer === null) return;

        if (answer === "➕ Создать шаблон") {
            const draft = await collectTemplateDraft(context, allianceId);
            if (!draft) continue;

            const confirm = await askYesNo(context, formatDraftPreview(draft), "✅ Создать", "❌ Отмена");
            if (confirm !== true) {
                await context.send("Создание шаблона отменено.");
                continue;
            }

            try {
                const created = await prisma.allianceShopItemTemplate.create({
                    data: {
                        allianceId,
                        name: draft.name,
                        coinId: draft.coinId,
                        inventoryEnabled: draft.inventoryEnabled,
                        limitEnabled: draft.limitEnabled,
                        limit: draft.limit,
                        expirationDays: draft.expirationDays,
                        isBundle: draft.isBundle,
                        askImage: draft.askImage
                    }
                });
                await context.send(`✅ Шаблон «${created.name}» создан (ID: ${created.id}).`);
            } catch (error: any) {
                await context.send(getTemplateSaveError(error));
            }
            continue;
        }

        if (answer === "← Назад") {
            cursor = Math.max(0, cursor - TEMPLATE_PAGE_SIZE);
            continue;
        }
        if (answer === "Далее →") {
            cursor = Math.min(Math.max(0, templates.length - 1), cursor + TEMPLATE_PAGE_SIZE);
            continue;
        }
        if (answer === "🔙 Выйти") {
            await Main_Menu_Admin_Init(context);
            return;
        }

        const templateMatch = answer.match(/^📋\s*ID\s*(\d+)$/i);
        if (!templateMatch) {
            await context.send("❌ Выберите кнопку из меню или напишите «назад».");
            continue;
        }

        const templateId = Number(templateMatch[1]);
        const template = await prisma.allianceShopItemTemplate.findFirst({
            where: { id: templateId, allianceId },
            include: { coin: true }
        });
        if (!template) {
            await context.send("❌ Шаблон не найден в этой ролевой.");
            continue;
        }

        const actionKeyboard = new KeyboardBuilder()
            .textButton({ label: "✏️ Изменить", color: "primary" })
            .textButton({ label: "🗑 Удалить", color: "negative" }).row()
            .textButton({ label: "🔙 К шаблонам", color: "secondary" })
            .oneTime();

        const action = await askText(
            context,
            `📋 Шаблон «${template.name}»\n\n` +
            `💰 Валюта: ${template.coin?.smile ?? ""} ${template.coin?.name ?? "не найдена"} (ID ${template.coinId})\n` +
            `🎒 В инвентарь: ${template.inventoryEnabled ? "да" : "нет"}\n` +
            `📦 Лимит: ${template.limitEnabled ? template.limit : "без лимита"}\n` +
            `⌛ Срок годности: ${Format_Expiration_Days(template.expirationDays)}\n` +
            `📦 Набор: ${template.isBundle ? "да" : "нет"}\n` +
            `🖼 Спрашивать изображение: ${template.askImage ? "да" : "нет"}\n\n` +
            `Выберите действие:`,
            actionKeyboard
        );

        if (action === null || action === "🔙 К шаблонам") continue;

        if (action === "✏️ Изменить") {
            const draft = await collectTemplateDraft(context, allianceId, template);
            if (!draft) continue;

            const confirm = await askYesNo(context, formatDraftPreview(draft), "✅ Сохранить", "❌ Отмена");
            if (confirm !== true) {
                await context.send("Изменение шаблона отменено.");
                continue;
            }

            try {
                const updated = await prisma.allianceShopItemTemplate.update({
                    where: { id: template.id },
                    data: {
                        name: draft.name,
                        coinId: draft.coinId,
                        inventoryEnabled: draft.inventoryEnabled,
                        limitEnabled: draft.limitEnabled,
                        limit: draft.limit,
                        expirationDays: draft.expirationDays,
                        isBundle: draft.isBundle,
                        askImage: draft.askImage
                    }
                });
                await context.send(`✅ Шаблон обновлён: «${updated.name}».`);
            } catch (error: any) {
                await context.send(getTemplateSaveError(error));
            }
            continue;
        }

        if (action === "🗑 Удалить") {
            const confirm = await askYesNo(
                context,
                `Удалить шаблон «${template.name}»? Это не удалит уже созданные товары.`,
                "✅ Удалить",
                "❌ Оставить"
            );
            if (confirm !== true) continue;

            await prisma.allianceShopItemTemplate.delete({ where: { id: template.id } });
            await context.send(`✅ Шаблон «${template.name}» удалён.`);
            cursor = Math.max(0, cursor - (pageTemplates.length === 1 ? TEMPLATE_PAGE_SIZE : 0));
        }
    }
}

async function collectTemplateDraft(context: any, allianceId: number, existing?: any): Promise<TemplateDraft | null> {
    const nameInput = await askText(
        context,
        `${existing ? `Текущее название: ${existing.name}\n` : ""}Введите название шаблона (1–80 символов):`
    );
    if (nameInput === null) return null;
    const name = nameInput.trim();
    if (!name || name.length > 80) {
        await context.send("❌ Название шаблона должно содержать от 1 до 80 символов.");
        return null;
    }

    const coins = await prisma.allianceCoin.findMany({
        where: { id_alliance: allianceId },
        orderBy: { order: "asc" }
    });
    if (!coins.length) {
        await context.send("❌ В ролевой нет валют. Сначала создайте валюту.");
        return null;
    }

    const selectedCoinId = await selectCoin(context, coins, Number(existing?.coinId ?? 0));
    if (selectedCoinId === null) return null;
    const selectedCoin = coins.find((coin: any) => coin.id === selectedCoinId);
    if (!selectedCoin) return null;

    const inventoryEnabled = await askYesNo(
        context,
        "Добавлять товар в инвентарь при покупке?",
        "Да",
        "Нет",
        existing ? Boolean(existing.inventoryEnabled) : true
    );
    if (inventoryEnabled === null) return null;

    const limitEnabled = await askYesNo(
        context,
        "Делать товары по шаблону лимитными?",
        "Да",
        "Нет",
        existing ? Boolean(existing.limitEnabled) : false
    );
    if (limitEnabled === null) return null;

    let limit = 0;
    if (limitEnabled) {
        const limitValue = await askPositiveInteger(
            context,
            `Введите количество товара на складе${existing?.limitEnabled ? ` (текущий лимит: ${existing.limit})` : ""}:`
        );
        if (limitValue === null) return null;
        limit = limitValue;
    }

    const expirationInput = await askText(
        context,
        `Срок годности (например 14д или 2н). «нет» или 0 — бессрочно${existing ? `; сейчас: ${Format_Expiration_Days(existing.expirationDays)}` : ""}:`
    );
    if (expirationInput === null) return null;
    const parsedExpiration = Parse_Expiration_Days(expirationInput || "нет");
    if (!parsedExpiration.valid) {
        await context.send("❌ Некорректный срок. Используйте формат 14д, 2н или «нет».");
        return null;
    }

    const isBundle = await askYesNo(
        context,
        "Создаваемый товар является набором?",
        "Да",
        "Нет",
        existing ? Boolean(existing.isBundle) : false
    );
    if (isBundle === null) return null;

    const askImage = await askYesNo(
        context,
        "Спрашивать изображение при создании товара?",
        "Да",
        "Нет",
        existing ? Boolean(existing.askImage) : true
    );
    if (askImage === null) return null;

    return {
        name,
        coinId: selectedCoin.id,
        coinName: selectedCoin.name,
        coinSmile: selectedCoin.smile,
        inventoryEnabled,
        limitEnabled,
        limit,
        expirationDays: parsedExpiration.days,
        isBundle,
        askImage
    };
}

async function askPositiveInteger(context: any, message: string): Promise<number | null> {
    while (true) {
        const input = await askText(context, message);
        if (input === null) return null;

        if (!/^\d+$/.test(input)) {
            await context.send("❌ Введите целое положительное число.");
            continue;
        }

        const value = Number(input);
        if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) {
            await context.send("❌ Лимит должен быть от 1 до 2 147 483 647.");
            continue;
        }
        return value;
    }
}

async function selectCoin(context: any, coins: any[], currentCoinId: number): Promise<number | null> {
    let cursor = 0;
    while (true) {
        const pageCoins = coins.slice(cursor, cursor + COIN_PAGE_SIZE);
        const keyboard = new KeyboardBuilder();
        for (const coin of pageCoins) {
            keyboard.textButton({ label: `💳 ID ${coin.id}`, color: coin.id === currentCoinId ? "positive" : "secondary" }).row();
        }
        if (cursor > 0) keyboard.textButton({ label: "← Назад", color: "secondary" });
        if (cursor + COIN_PAGE_SIZE < coins.length) keyboard.textButton({ label: "Далее →", color: "secondary" });
        keyboard.textButton({ label: "🔙 Отмена", color: "negative" }).oneTime();

        const list = pageCoins.map((coin: any) => `${coin.smile} ${coin.id} — ${coin.name}`).join("\n");
        const answer = await askText(context, `💰 Выберите валюту:\n\n${list}`, keyboard);
        if (answer === null || answer === "🔙 Отмена") return null;
        if (answer === "← Назад") {
            cursor = Math.max(0, cursor - COIN_PAGE_SIZE);
            continue;
        }
        if (answer === "Далее →") {
            cursor = Math.min(Math.max(0, coins.length - 1), cursor + COIN_PAGE_SIZE);
            continue;
        }
        const match = answer.match(/^💳\s*ID\s*(\d+)$/i);
        if (!match) {
            await context.send("❌ Выберите валюту кнопкой из списка.");
            continue;
        }
        const selected = coins.find((coin: any) => coin.id === Number(match[1]));
        if (selected) return selected.id;
    }
}

async function askYesNo(
    context: any,
    message: string,
    yesLabel: string,
    noLabel: string,
    currentValue?: boolean
): Promise<boolean | null> {
    const keyboard = new KeyboardBuilder()
        .textButton({ label: yesLabel, color: "positive" })
        .textButton({ label: noLabel, color: "negative" })
        .oneTime();
    const suffix = currentValue === undefined ? "" : `\nСейчас: ${currentValue ? "да" : "нет"}.`;
    const answer = await askText(context, `${message}${suffix}`, keyboard);
    if (answer === null || /^(назад|отмена)$/i.test(answer)) return null;
    if (answer === yesLabel || /^да|yes$/i.test(answer)) return true;
    if (answer === noLabel || /^нет|no$/i.test(answer)) return false;
    await context.send(`❌ Выберите «${yesLabel}» или «${noLabel}».`);
    return null;
}

async function askText(context: any, message: string, keyboard?: KeyboardBuilder): Promise<string | null> {
    const answer = await context.question(message, {
        ...(keyboard ? { keyboard: keyboard.oneTime() } : {}),
        answerTimeLimit,
        disableAutoBack: true
    });
    if (answer?.isTimeout) {
        await context.send("⏰ Время ожидания ответа истекло.");
        return null;
    }
    const text = String(answer?.text ?? "").trim();
    if (/^(назад|отмена|cancel)$/i.test(text)) return null;
    return text;
}

function formatDraftPreview(draft: TemplateDraft): string {
    return `сохранить шаблон «${draft.name}»?\n\n` +
        `💰 Валюта: ${draft.coinSmile} ${draft.coinName} (ID ${draft.coinId})\n` +
        `🎒 В инвентарь: ${draft.inventoryEnabled ? "да" : "нет"}\n` +
        `📦 Лимит: ${draft.limitEnabled ? draft.limit : "без лимита"}\n` +
        `⌛ Срок годности: ${Format_Expiration_Days(draft.expirationDays)}\n` +
        `📦 Набор: ${draft.isBundle ? "да" : "нет"}\n` +
        `🖼 Спрашивать изображение: ${draft.askImage ? "да" : "нет"}`;
}

function getTemplateSaveError(error: any): string {
    if (error?.code === "P2002") {
        return "❌ Шаблон с таким названием уже существует в этой ролевой.";
    }
    return `❌ Не удалось сохранить шаблон: ${error?.message ?? error}`;
}
