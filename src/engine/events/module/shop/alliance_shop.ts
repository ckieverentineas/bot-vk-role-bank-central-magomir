import { Keyboard, KeyboardBuilder } from "vk-io";
import prisma from "../prisma_client";
import { answerTimeLimit, timer_text } from "../../../..";
import { Confirm_User_Success, Get_Url_Picture, Keyboard_Index, Send_Message_Question, Send_Message_Smart } from "../../../core/helper";
import { AllianceShopCategory_Printer } from "./alliance_shop_category";
import { button_alliance_return } from "../data_center/standart";
import { isFullAdmin } from "../../../core/permissions";

export async function AllianceShop_Get(cursor: number, id_alliance: number, fullAdmin: boolean) {
    const batchSize = 5;
    let counter = 0;
    let limiter = 0;
    let res: any[] = [];

    for (const shop of await prisma.allianceShop.findMany({
        where: { id_alliance, ...(fullAdmin ? {} : { isAdminOnly: false }) }
    })) {
        if ((cursor <= counter && batchSize + cursor >= counter) && limiter < batchSize) {
            res.push(shop);
            limiter++;
        }
        counter++;
    }

    return res;
}

export async function AllianceShop_Printer(context: any, id_alliance: number, user: any) {
    const fullAdmin = await isFullAdmin(user);
    const shopWhere = { id_alliance, ...(fullAdmin ? {} : { isAdminOnly: false }) };
    let shop_tr = false;
    let cursor = 0;

    while (!shop_tr) {
        const keyboard = new KeyboardBuilder();
        let event_logger = '';

        for await (const shop of await AllianceShop_Get(cursor, id_alliance, fullAdmin)) {
            const user_owner = await prisma.user.findFirst({ where: { id: shop.id_user_owner } })
            keyboard.textButton({
                label: `${shop.isAdminOnly ? '🔐' : '🧾'} ${shop.id}-${shop.name.slice(0, shop.isAdminOnly ? 28 : 30)}`,
                payload: { command: 'allianceshop_select', cursor: cursor, id_shop: shop.id },
                color: 'secondary'
            })
            .textButton({
                label: `✏`,
                payload: { command: 'allianceshop_edit', cursor, id_shop: shop.id },
                color: 'secondary'
            })
            .textButton({
                label: `⛔`,
                payload: { command: 'allianceshop_delete', cursor: cursor, id_shop: shop.id },
                color: 'negative'
            }).row();

            event_logger += `${shop.isAdminOnly ? '🔐 Только полные админы' : '💬 Для всех'}: ${shop.id} - ${shop.name}, владелец [${user_owner?.name}-${user_owner?.id}]\n`;
        }

        if (cursor >= 5) {
            keyboard.textButton({
                label: `←`,
                payload: { command: 'allianceshop_back', cursor },
                color: 'secondary'
            });
        }

        const shop_counter = await prisma.allianceShop.count({ where: shopWhere });
        if (5 + cursor < shop_counter) {
            keyboard.textButton({
                label: `→`,
                payload: { command: 'allianceshop_next', cursor },
                color: 'secondary'
            });
        }

        keyboard.textButton({
            label: `➕`,
            payload: { command: 'allianceshop_create', cursor },
            color: 'positive'
        }).row()
        event_logger += `\n${1 + cursor} из ${shop_counter}`;
        const shop_bt = await Send_Message_Question(context, `🛍 Выберите магазин:\n${event_logger}`, keyboard, undefined);
        if (shop_bt.exit) { await context.send(`Вы отменили управление магазинами.`, { keyboard: button_alliance_return }); return await Keyboard_Index(context, `⌛ Магазины уже здесь, как такое произошло?`); }
        const config: any = {
            'allianceshop_select': AllianceShop_Select,
            'allianceshop_create': AllianceShop_Create,
            'allianceshop_next': AllianceShop_Next,
            'allianceshop_back': AllianceShop_Back,
            'allianceshop_delete': AllianceShop_Delete,
            'allianceshop_edit': AllianceShop_Edit
        };

        const ans = await config[shop_bt.payload.command](context, shop_bt.payload, id_alliance, fullAdmin);
        cursor = ans?.cursor ?? cursor;
        shop_tr = ans.stop ?? false;
    }
    await Keyboard_Index(context, `⌛ Магазины уже здесь, как такое произошло?`)
}

async function AllianceShop_Edit(context: any, data: any, id_alliance: number, fullAdmin: boolean) {
    const res = { cursor: data.cursor };
    const shop_id = data.id_shop;

    while (true) {
        const shop_check = await prisma.allianceShop.findFirst({
            where: { id: shop_id, id_alliance, ...(fullAdmin ? {} : { isAdminOnly: false }) }
        });
        if (!shop_check) {
            await context.send(`❌ Магазин не найден.`);
            return res;
        }

        const keyboard = new KeyboardBuilder()
            .textButton({ label: '✏ Название', payload: { command: 'allianceshop_edit_name', cursor: data.cursor, id_shop: shop_check.id }, color: 'secondary' })
            .textButton({ label: '🖼 Картинка', payload: { command: 'allianceshop_edit_image', cursor: data.cursor, id_shop: shop_check.id }, color: 'secondary' }).row();

        const text =
            `🛍 Редактирование магазина "${shop_check.name}"\n\n` +
            `🧾 ID: ${shop_check.id}\n` +
            `🔐 Доступ: ${shop_check.isAdminOnly ? 'только для админов' : 'для всех'}\n` +
            `📷 Картинка: ${shop_check.image || 'нет'}\n\n` +
            `Выберите, что изменить:`;

        const answer = await Send_Message_Question(context, text, keyboard, shop_check.image || undefined);
        if (answer.exit) { return res; }

        const config: any = {
            'allianceshop_edit_name': AllianceShop_Edit_Name,
            'allianceshop_edit_image': AllianceShop_Edit_Image
        };

        if (answer.payload?.command in config) {
            await config[answer.payload.command](context, answer.payload);
        }
    }
}

async function AllianceShop_Edit_Name(context: any, data: any) {
    const res = { cursor: data.cursor };
    const shop_check = await prisma.allianceShop.findFirst({ where: { id: data.id_shop } });
    if (!shop_check) { return res; }

    const name = await context.question(
        `🧷 Вы редактируете магазин "${shop_check.name}". Введите новое название (до 100 символов):`,
        { answerTimeLimit }
    );

    if (name.isTimeout) {
        await context.send(`⏰ Время ожидания истекло!`);
        return res;
    }

    if (name.text.length === 0 || name.text.length > 100) {
        await context.send(`💡 Название должно быть от 1 до 100 символов!`);
        return res;
    }

    const updatedShop = await prisma.allianceShop.update({
        where: { id: shop_check.id },
        data: { name: name.text }
    });

    if (updatedShop) { await Send_Message_Smart(context, `"Конфигурация магазинов" --> изменено название магазина: ${shop_check.id}-${shop_check.name} -> ${updatedShop.id}-${updatedShop.name}`, 'admin_solo') }

    return res;
}

async function AllianceShop_Edit_Image(context: any, data: any) {
    const res = { cursor: data.cursor };
    const shop_check = await prisma.allianceShop.findFirst({ where: { id: data.id_shop } });
    if (!shop_check) { return res; }

    const imageUrl = await context.question(`📷 Вставьте только ссылку на изображение (или "нет"), сейчас [${shop_check.image || 'нет'}]:`, timer_text);
    if (imageUrl.isTimeout) { return res; }

    const image_url = imageUrl.text.toLowerCase() === 'нет' ? '' : Get_Url_Picture(imageUrl.text) ?? '';
    const updatedShop = await prisma.allianceShop.update({
        where: { id: shop_check.id },
        data: { image: image_url }
    });

    if (updatedShop) { await Send_Message_Smart(context, `"Конфигурация магазинов" --> изменена картинка магазина [${shop_check.id}-${shop_check.name}]: ${shop_check.image || 'нет'} -> ${updatedShop.image || 'нет'}`, 'admin_solo') }

    return res;
}

async function AllianceShop_Delete(context: any, data: any, id_alliance: number, fullAdmin: boolean) {
    const res = { cursor: data.cursor };
    const shop_check = await prisma.allianceShop.findFirst({
        where: { id: data.id_shop, id_alliance, ...(fullAdmin ? {} : { isAdminOnly: false }) }
    });
    const confirm: { status: boolean, text: string } = await Confirm_User_Success(context, `удалить магазин ${shop_check?.id}-${shop_check?.name}?`);
    //await context.send(confirm.text);
    if (!confirm.status) return res;
    const confirm2: { status: boolean, text: string } = await Confirm_User_Success(context, `удалить магазин ${shop_check?.id}-${shop_check?.name}, все категории магазина и их товары?`);
    //await context.send(confirm.text);
    if (!confirm2.status) return res;
    const confirm3: { status: boolean, text: string } = await Confirm_User_Success(context, `ТОЧНО удалить магазин ${shop_check?.id}-${shop_check?.name}? (Все покупки из данного магазина в инвентарях игроков останутся, не пропадут)`);
    //await context.send(confirm.text);
    if (!confirm3.status) return res;

    if (shop_check) {
        const shop_del = await prisma.allianceShop.delete({ where: { id: shop_check.id } });
        if (shop_del) { await Send_Message_Smart(context, `"Конфигурация магазинов" -->  удален магазин: ${shop_del.id}-${shop_del.name}`, 'admin_solo') }
    }

    return res;
}

async function AllianceShop_Select(context: any, data: any, id_alliance: number, fullAdmin: boolean) {
    const res = { cursor: data.cursor };
    const shop = await prisma.allianceShop.findFirst({
        where: { id: data.id_shop, id_alliance, ...(fullAdmin ? {} : { isAdminOnly: false }) }
    });
    if (!shop) {
        await context.send(`❌ Магазин не найден или у вас нет к нему доступа.`);
        return res;
    }
    await AllianceShopCategory_Printer(context, data.id_shop);
    return res;
}

async function AllianceShop_Next(context: any, data: any) {
    const res = { cursor: data.cursor + 5 };
    return res;
}

async function AllianceShop_Back(context: any, data: any) {
    const res = { cursor: data.cursor - 5 };
    return res;
}

async function AllianceShop_Create(context: any, data: any, id_alliance: number) {
    const res = { cursor: data.cursor };
    let name_loc = null;

    while (!name_loc) {
        const name = await context.question(`🧷 Введите название нового магазина:`, timer_text);
        if (name.isTimeout) {
            await context.send(`⏰ Время истекло!`);
            return res;
        }
        if (name.text.length > 0 && name.text.length <= 100) {
            name_loc = name.text;
        } else {
            await context.send(`💡 Название должно быть от 1 до 100 символов!`);
        }
    }

    let image_url = ''
    const imageUrl = await context.question(`📷 Вставьте только ссылку на изображение (или "нет"):`, timer_text);
    if (imageUrl.isTimeout) return res;
    image_url = imageUrl.text.toLowerCase() === 'нет' ? '' : Get_Url_Picture(imageUrl.text) ?? '';

    const account = await prisma.account.findFirst({ where: { idvk: context.senderId } });
    const creator = account
        ? await prisma.user.findFirst({ where: { id: account.select_user } })
        : null;
    const canCreateAdminShop = await isFullAdmin(creator);
    const visibilityKeyboard = new KeyboardBuilder()
        .textButton({ label: 'Для всех', payload: { command: 'shop_public' }, color: 'positive' });
    if (canCreateAdminShop) {
        visibilityKeyboard
            .textButton({ label: 'Только для админов', payload: { command: 'shop_admin_only' }, color: 'secondary' });
    }
    const visibility = await context.question(
        `Кто сможет видеть магазин «${name_loc}»?`,
        { keyboard: visibilityKeyboard.inline().oneTime(), answerTimeLimit }
    );
    if (visibility.isTimeout) {
        await context.send(`⏰ Время выбора истекло.`);
        return res;
    }
    const isAdminOnly = visibility.payload?.command === 'shop_admin_only';
    if (isAdminOnly && !canCreateAdminShop) {
        await context.send(`❌ Создавать магазины для админов могут только администраторы.`);
        return res;
    }
    if (!isAdminOnly && visibility.payload?.command !== 'shop_public') {
        await context.send(`❌ Создание магазина отменено.`);
        return res;
    }

    const allianceId = id_alliance;
    const shop_cr = await prisma.allianceShop.create({
        data: {
            name: name_loc,
            id_alliance: allianceId,
            image: image_url,
            isAdminOnly
        }
    });

    if (shop_cr) {
        await Send_Message_Smart(
            context,
            `"Конфигурация магазинов" --> открыт новый магазин: ${shop_cr.id}-${shop_cr.name}; доступ: ${shop_cr.isAdminOnly ? 'только полным админам' : 'для всех'}`,
            'admin_solo'
        );
    }

    return res;
}

