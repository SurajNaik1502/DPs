import express from 'express';
import cors from 'cors';
import pg from 'pg';

const { Pool } = pg;
const app = express();
const port = 3001;

app.use(cors());
app.use(express.json());

const pool = new Pool({
    host: 'localhost',
    port: 5432,
    user: 'postgres',
    password: '',
    database: 'dps_recipe',
});

const normalizeUnitCode = (unit) => {
    const value = String(unit || 'KG').trim().toUpperCase();
    return {
        'U-KG': 'KG', KG: 'KG', 'U-G': 'G', G: 'G',
        'U-L': 'LTR', L: 'LTR', LTR: 'LTR', 'U-ML': 'ML', ML: 'ML',
        'U-PCS': 'PCS', PCS: 'PCS', 'U-BUNCH': 'BNCH', BNCH: 'BNCH',
        'U-PLT': 'PLT', PLT: 'PLT',
    }[value] || value;
};

const inferItemCategory = (description) => {
    const text = String(description || '').toLowerCase();
    if (/oil|ghee|butter|dalda/.test(text)) return 'Oils & Fats';
    if (/milk|cheese|paneer|cream|dairy/.test(text)) return 'Dairy & Milk Products';
    if (/rice|rava|poha|wheat|grain|flour/.test(text)) return 'Grains & Cereals';
    if (/dal|matki|channa|peas|bean|urad/.test(text)) return 'Pulses & Legumes';
    if (/onion|potato|tomato|carrot|capsicum|spinach|ginger|garlic/.test(text)) return 'Vegetables';
    if (/chilly|chilli|mirchi|pepper|masala|powder|jeera|turmeric|spice/.test(text)) return 'Spices & Masalas';
    if (/salt/.test(text)) return 'Seasonings';
    if (/sugar|jaggery/.test(text)) return 'Sweeteners';
    if (/water/.test(text)) return 'Beverages & Utilities';
    return 'General';
};

const generateNextItemCode = async (client) => {
    const result = await client.query(`
        SELECT item_code FROM item_master
        WHERE item_code ~ '^IRM-[0-9]+$'
        ORDER BY CAST(SUBSTRING(item_code FROM '([0-9]+)$') AS INTEGER) DESC
        LIMIT 1
    `);
    const current = result.rows[0] ? Number(result.rows[0].item_code.replace(/[^0-9]/g, '')) : 0;
    return `IRM-${String(current + 1).padStart(3, '0')}`;
};

app.get('/api/health', async (_req, res) => {
    try {
        await pool.query('SELECT 1');
        res.json({ ok: true });
    } catch (error) {
        res.status(500).json({ ok: false, error: error.message });
    }
});

app.get('/api/units', async (_req, res) => {
    try {
        const result = await pool.query(`
      SELECT code AS id, code, name, kind, is_base AS "isBase"
      FROM units ORDER BY code
    `);
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.get('/api/items', async (_req, res) => {
    try {
        const result = await pool.query(`
      SELECT item_code AS code, item_desc AS name, category,
             base_unit AS "baseUnitId", is_active AS active
      FROM item_master ORDER BY item_code
    `);
        res.json(result.rows.map((item) => ({
            id: item.code,
            code: item.code,
            name: item.name,
            kind: 'raw',
            category: item.category,
            baseUnitId: item.baseUnitId,
            purchaseUnitId: item.baseUnitId,
            minStock: 0,
            active: item.active,
        })));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/items', async (req, res) => {
    try {
        const item = req.body;
        const name = item.name || item.itemDesc;
        if (!name) throw new Error('Item description is required');

        const existing = await pool.query(`
            SELECT item_code AS code, is_active AS active
            FROM item_master
            WHERE LOWER(TRIM(item_desc)) = LOWER(TRIM($1))
            LIMIT 1
        `, [name]);

        const code = item.code || item.itemCode || existing.rows[0]?.code || await generateNextItemCode(pool);

        const result = await pool.query(`
      INSERT INTO item_master (item_code, item_desc, category, base_unit, is_active)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (item_code) DO UPDATE SET
        item_desc = EXCLUDED.item_desc,
        category = EXCLUDED.category,
        base_unit = EXCLUDED.base_unit,
        is_active = EXCLUDED.is_active
      RETURNING item_code AS code, item_desc AS name, category,
                base_unit AS "baseUnitId", is_active AS active
    `, [code, name, item.category || inferItemCategory(name), 'KG', existing.rows[0]?.active ?? (item.active !== false)]);

        res.status(201).json({
            id: result.rows[0].code,
            code: result.rows[0].code,
            name: result.rows[0].name,
            kind: 'raw',
            category: result.rows[0].category,
            baseUnitId: result.rows[0].baseUnitId,
            purchaseUnitId: result.rows[0].baseUnitId,
            minStock: 0,
            active: result.rows[0].active,
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/items/:code', async (req, res) => {
    try {
        const item = req.body;
        const result = await pool.query(`
      UPDATE item_master SET
        item_desc = $2, category = $3, base_unit = $4, is_active = $5
      WHERE item_code = $1
      RETURNING item_code AS code, item_desc AS name, category,
                base_unit AS "baseUnitId", is_active AS active
    `, [req.params.code, item.name || item.itemDesc || '', item.category || 'General', normalizeUnitCode(item.baseUnitId || item.baseUnit), item.active !== false]);

        if (result.rows.length === 0) return res.status(404).json({ error: 'Item not found' });
        res.json({ id: result.rows[0].code, code: result.rows[0].code, name: result.rows[0].name, kind: 'raw', category: result.rows[0].category, baseUnitId: result.rows[0].baseUnitId, purchaseUnitId: result.rows[0].baseUnitId, minStock: 0, active: result.rows[0].active });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/items/:code', async (req, res) => {
    try {
        const result = await pool.query('DELETE FROM item_master WHERE item_code = $1 RETURNING item_code', [req.params.code]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Item not found' });
        res.json({ deleted: true, code: req.params.code });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/items/bulk', async (req, res) => {
    const client = await pool.connect();
    try {
        const items = Array.isArray(req.body) ? req.body : req.body.items;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ error: 'No item rows provided' });
        }

        await client.query('BEGIN');
        const imported = [];

        for (let index = 0; index < items.length; index += 1) {
            const item = items[index];
            const itemDesc = String(item.itemDesc || item.name || '').trim();
            if (!itemDesc) {
                throw new Error(`Row ${index + 2}: Item Description is required`);
            }

            const existing = await client.query(`
                SELECT item_code AS code, is_active AS active
                FROM item_master
                WHERE LOWER(TRIM(item_desc)) = LOWER(TRIM($1))
                LIMIT 1
            `, [itemDesc]);

            let code = existing.rows[0]?.code;
            if (!code) code = await generateNextItemCode(client);

            const category = inferItemCategory(itemDesc);
            const active = existing.rows[0]?.active ?? true;

            const result = await client.query(`
                INSERT INTO item_master (item_code, item_desc, category, base_unit, is_active)
                VALUES ($1, $2, $3, 'KG', $4)
                ON CONFLICT (item_code) DO UPDATE SET
                    item_desc = EXCLUDED.item_desc,
                    category = EXCLUDED.category,
                    base_unit = 'KG',
                    is_active = item_master.is_active
                RETURNING item_code AS code, item_desc AS name, category,
                          base_unit AS "baseUnitId", is_active AS active
            `, [code, itemDesc, category, active]);

            imported.push(result.rows[0]);
        }

        await client.query('COMMIT');
        res.status(201).json({ imported: imported.length, items: imported });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.get('/api/purchases', async (_req, res) => {
    try {
        const result = await pool.query(`
      SELECT purchase_id AS id, purchase_id AS "batchNo", purchase_date AS date,
             '' AS supplier, item_code AS "itemId", quantity AS qty,
             unit_code AS "unitId", rate, 0 AS "taxPct", 0 AS freight,
             'usr-purchase' AS "createdBy"
      FROM purchase ORDER BY purchase_date DESC, purchase_id DESC
    `);
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/purchases', async (req, res) => {
    try {
        const p = req.body;
        let itemCode = p.itemCode || p.itemId;
        if (!itemCode && p.itemName) {
            const itemResult = await pool.query(`
                SELECT item_code AS code FROM item_master
                WHERE LOWER(TRIM(item_desc)) = LOWER(TRIM($1))
                LIMIT 1
            `, [p.itemName]);
            itemCode = itemResult.rows[0]?.code;
        }
        if (!itemCode) throw new Error('Item was not found in Item Master');
        const unitCode = normalizeUnitCode(p.unitCode || p.unitId || 'KG');

        const result = await pool.query(`
      INSERT INTO purchase (purchase_date, item_code, quantity, unit_code, rate)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING purchase_id AS id, purchase_id AS "batchNo", purchase_date AS date,
                '' AS supplier, item_code AS "itemId", quantity AS qty,
                unit_code AS "unitId", rate, 0 AS "taxPct", 0 AS freight,
                'usr-purchase' AS "createdBy"
    `, [p.date || p.purchaseDate, itemCode, Number(p.qty ?? p.quantity), unitCode, Number(p.rate ?? 0)]);
        res.status(201).json(result.rows[0]);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/purchases/:id', async (req, res) => {
    try {
        const p = req.body;
        const result = await pool.query(`
      UPDATE purchase SET purchase_date=$2, item_code=$3, quantity=$4, unit_code=$5, rate=$6
      WHERE purchase_id=$1
      RETURNING purchase_id AS id, purchase_id AS "batchNo", purchase_date AS date,
                '' AS supplier, item_code AS "itemId", quantity AS qty,
                unit_code AS "unitId", rate, 0 AS "taxPct", 0 AS freight,
                'usr-purchase' AS "createdBy"
    `, [req.params.id, p.date || p.purchaseDate, itemCode, Number(p.qty ?? p.quantity), unitCode, Number(p.rate ?? 0)]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Purchase not found' });
        res.json(result.rows[0]);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.post('/api/purchases/bulk', async (req, res) => {
    const client = await pool.connect();
    try {
        const purchases = Array.isArray(req.body) ? req.body : req.body.purchases;
        if (!Array.isArray(purchases) || purchases.length === 0) {
            return res.status(400).json({ error: 'No purchase rows provided' });
        }

        await client.query('BEGIN');
        const inserted = [];
        for (let index = 0; index < purchases.length; index += 1) {
            const p = purchases[index];
            let itemCode = p.itemCode || p.itemId;
            const itemName = String(p.itemName || p.item || '').trim();

            if (!itemCode && itemName) {
                const itemResult = await client.query(`
                    SELECT item_code AS code FROM item_master
                    WHERE LOWER(TRIM(item_desc)) = LOWER(TRIM($1))
                    LIMIT 1
                `, [itemName]);
                itemCode = itemResult.rows[0]?.code;

                if (!itemCode) {
                    const partialResult = await client.query(`
                        SELECT item_code AS code FROM item_master
                        WHERE LOWER(item_desc) LIKE '%' || LOWER($1) || '%'
                        LIMIT 1
                    `, [itemName]);
                    itemCode = partialResult.rows[0]?.code;
                }
            }

            if (!itemCode) throw new Error(`Row ${index + 2}: item "${itemName || 'Unknown'}" was not found in Item Master`);

            const unitCode = normalizeUnitCode(p.unitCode || p.unitId || 'KG');
            const unitCheck = await client.query('SELECT 1 FROM units WHERE code=$1', [unitCode]);
            if (unitCheck.rows.length === 0) throw new Error(`Row ${index + 2}: unknown unit code "${unitCode}"`);

            const result = await client.query(`
        INSERT INTO purchase (purchase_date, item_code, quantity, unit_code, rate)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING purchase_id AS id, purchase_id AS "batchNo", purchase_date AS date,
                  '' AS supplier, item_code AS "itemId", quantity AS qty,
                  unit_code AS "unitId", rate, 0 AS "taxPct", 0 AS freight,
                  'usr-purchase' AS "createdBy"
      `, [p.date || p.purchaseDate, itemCode, Number(p.qty ?? p.quantity), unitCode, Number(p.rate ?? 0)]);
            inserted.push(result.rows[0]);
        }
        await client.query('COMMIT');
        res.status(201).json({ imported: inserted.length, purchases: inserted });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.get('/api/recipes', async (_req, res) => {
    try {
        const result = await pool.query(`
      SELECT recipe_code AS code, recipe_name AS name, is_subrecipe,
             is_menuitem, remarks, is_active
      FROM recipe ORDER BY recipe_code
    `);
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/recipes', async (req, res) => {
    const client = await pool.connect();
    try {
        const r = req.body;
        const name = String(r.name || r.recipeName || '').trim();
        if (!name) throw new Error('Recipe name is required');

        let code = String(r.code || r.recipeCode || '').trim();
        if (!code) {
            const prefix = r.kind === 'menu' ? 'RC' : 'RCP';
            const codeResult = await client.query(`
                SELECT recipe_code FROM recipe
                WHERE recipe_code ~ $1
                ORDER BY CAST(SUBSTRING(recipe_code FROM '([0-9]+)$') AS INTEGER) DESC
                LIMIT 1
            `, [`^${prefix}-[0-9]+$`]);
            const current = codeResult.rows[0]
                ? Number(codeResult.rows[0].recipe_code.replace(/[^0-9]/g, ''))
                : 0;
            code = `${prefix}-${String(current + 1).padStart(3, '0')}`;
        }

        await client.query('BEGIN');
        await client.query(`
            INSERT INTO recipe (
                recipe_code, recipe_name, is_subrecipe, is_menuitem,
                remarks, is_active, yield_qty, yield_unit_code
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
            ON CONFLICT (recipe_code) DO UPDATE SET
                recipe_name=EXCLUDED.recipe_name,
                is_subrecipe=EXCLUDED.is_subrecipe,
                is_menuitem=EXCLUDED.is_menuitem,
                remarks=EXCLUDED.remarks,
                is_active=EXCLUDED.is_active,
                yield_qty=EXCLUDED.yield_qty,
                yield_unit_code=EXCLUDED.yield_unit_code
        `, [
            code,
            name,
            (r.kind || 'sub') === 'sub',
            (r.kind || 'sub') === 'menu',
            r.notes || r.remarks || '',
            r.isActive ?? true,
            Number(r.yieldQty) > 0 ? Number(r.yieldQty) : 1,
            normalizeUnitCode(r.yieldUnitId),
        ]);

        await client.query('DELETE FROM recipe_lines WHERE recipe_code = $1', [code]);
        const lines = Array.isArray(r.lines) ? r.lines : [];
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            const quantity = Number(line.qty);
            if (!line.refId || !(quantity > 0)) continue;

            if (line.source === 'recipe') {
                await client.query(`
                    INSERT INTO recipe_lines (
                        recipe_code, line_index, source_type, component_recipe_code,
                        quantity, unit_code
                    ) VALUES ($1,$2,'recipe',$3,$4,$5)
                `, [code, index, line.refId, quantity, normalizeUnitCode(line.unitId)]);
            } else {
                await client.query(`
                    INSERT INTO recipe_lines (
                        recipe_code, line_index, source_type, item_code,
                        quantity, unit_code
                    ) VALUES ($1,$2,'item',$3,$4,$5)
                `, [code, index, line.refId, quantity, normalizeUnitCode(line.unitId)]);
            }
        }

        await client.query('COMMIT');
        res.status(201).json({ code, name });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.put('/api/recipes/:code', async (req, res) => {
    req.body.code = req.body.code || req.params.code;
    req.body.id = req.params.code;
    // Reuse the create/upsert logic by forwarding to the POST handler.
    const client = await pool.connect();
    try {
        const r = req.body;
        const name = String(r.name || r.recipeName || '').trim();
        if (!name) throw new Error('Recipe name is required');

        const existingCode = req.params.code;
        const code = String(r.code || existingCode).trim();
        await client.query('BEGIN');

        if (code !== existingCode) {
            await client.query('UPDATE recipe SET recipe_code = $1 WHERE recipe_code = $2', [code, existingCode]);
        }

        await client.query(`
            UPDATE recipe SET
                recipe_name=$1, is_subrecipe=$2, is_menuitem=$3,
                remarks=$4, is_active=$5, yield_qty=$6, yield_unit_code=$7
            WHERE recipe_code=$8
        `, [
            name,
            (r.kind || 'sub') === 'sub',
            (r.kind || 'sub') === 'menu',
            r.notes || r.remarks || '',
            r.isActive ?? true,
            Number(r.yieldQty) > 0 ? Number(r.yieldQty) : 1,
            normalizeUnitCode(r.yieldUnitId),
            code,
        ]);

        await client.query('DELETE FROM recipe_lines WHERE recipe_code = $1', [code]);
        const lines = Array.isArray(r.lines) ? r.lines : [];
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            const quantity = Number(line.qty);
            if (!line.refId || !(quantity > 0)) continue;

            if (line.source === 'recipe') {
                await client.query(`
                    INSERT INTO recipe_lines (
                        recipe_code, line_index, source_type, component_recipe_code,
                        quantity, unit_code
                    ) VALUES ($1,$2,'recipe',$3,$4,$5)
                `, [code, index, line.refId, quantity, normalizeUnitCode(line.unitId)]);
            } else {
                await client.query(`
                    INSERT INTO recipe_lines (
                        recipe_code, line_index, source_type, item_code,
                        quantity, unit_code
                    ) VALUES ($1,$2,'item',$3,$4,$5)
                `, [code, index, line.refId, quantity, normalizeUnitCode(line.unitId)]);
            }
        }

        await client.query('COMMIT');
        res.json({ code, name });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.get('/api/state', async (_req, res) => {
    try {
        const [users, units, items, purchases, recipes, batches, batchItems, recipeLines, conversions] = await Promise.all([
            pool.query(`SELECT id, name, username, password, role FROM users ORDER BY name`),
            pool.query(`SELECT code AS id, code, name, kind, is_base AS "isBase" FROM units ORDER BY code`),
            pool.query(`SELECT item_code AS code, item_desc AS name, category, base_unit AS "baseUnitId", is_active AS active FROM item_master ORDER BY item_code`),
            pool.query(`SELECT purchase_id AS id, purchase_id AS "batchNo", purchase_date AS date, '' AS supplier, item_code AS "itemId", quantity AS qty, unit_code AS "unitId", rate, 0 AS "taxPct", 0 AS "freight", 'usr-purchase' AS "createdBy" FROM purchase ORDER BY purchase_date DESC, purchase_id DESC`),
            pool.query(`SELECT recipe_code AS code, recipe_name AS name, is_subrecipe, is_menuitem, remarks, is_active, yield_qty, yield_unit_code FROM recipe ORDER BY recipe_code`),
            pool.query(`SELECT batch_preparation_key AS id, recipe_code AS "recipeCode", prep_date AS "madeAt", total_quantity_prepared AS qty FROM batch_preparation ORDER BY prep_date DESC`),
            pool.query(`SELECT batch_preparation_key AS "batchKey", item_code AS "itemCode", quantity, unit_code AS "unitCode" FROM batch_preparation_items`),
            pool.query(`SELECT recipe_code AS "recipeCode", line_index AS "lineIndex", source_type AS "sourceType", item_code AS "itemCode", component_recipe_code AS "componentRecipeCode", quantity, unit_code AS "unitCode" FROM recipe_lines ORDER BY recipe_code, line_index`),
            pool.query(`SELECT conversion_key AS id, from_unit_code AS "fromUnitId", to_unit_code AS "toUnitId", factor, item_code AS "itemId", notes FROM unit_conversion ORDER BY conversion_key`),
        ]);

        const itemList = items.rows.map((item) => ({
            id: item.code,
            code: item.code,
            name: item.name,
            kind: 'raw',
            category: item.category,
            baseUnitId: item.baseUnitId,
            purchaseUnitId: item.baseUnitId,
            minStock: 0,
            active: item.active,
        }));

        const recipeList = recipes.rows.map((recipe) => {
            const recipeBatches = batches.rows.filter((batch) => batch.recipeCode === recipe.code);
            const latestBatch = recipeBatches.sort((a, b) => new Date(b.madeAt).getTime() - new Date(a.madeAt).getTime())[0];
            const storedLines = recipeLines.rows.filter((line) => line.recipeCode === recipe.code);
            const latestBatchItems = latestBatch
                ? batchItems.rows.filter((line) => line.batchKey === latestBatch.id)
                : [];
            const lines = storedLines.length > 0
                ? storedLines.map((line) => ({
                    id: `${recipe.code}-${line.lineIndex}`,
                    source: line.sourceType,
                    refId: line.sourceType === 'recipe' ? line.componentRecipeCode : line.itemCode,
                    qty: Number(line.quantity),
                    unitId: line.unitCode,
                }))
                : latestBatchItems.map((line, index) => ({
                    id: `${recipe.code}-batch-${index}`,
                    source: 'item',
                    refId: line.itemCode,
                    qty: Number(line.quantity),
                    unitId: line.unitCode,
                }));

            return {
                id: recipe.code,
                code: recipe.code,
                name: recipe.name,
                kind: recipe.is_subrecipe ? 'sub' : 'menu',
                yieldQty: Number(recipe.yield_qty ?? latestBatch?.qty ?? 1),
                yieldUnitId: recipe.yield_unit_code || 'KG',
                notes: recipe.remarks || '',
                sellingPrice: undefined,
                lines,
                batches: recipeBatches.map((batch) => ({
                    id: batch.id,
                    madeAt: batch.madeAt,
                    qty: Number(batch.qty),
                    unitId: 'KG',
                    notes: '',
                })),
            };
        });

        res.json({
            users: users.rows,
            units: units.rows,
            conversions: conversions.rows.map((conversion) => ({
                id: conversion.id,
                fromUnitId: conversion.fromUnitId,
                toUnitId: conversion.toUnitId,
                factor: Number(conversion.factor),
                itemId: conversion.itemId || undefined,
                notes: conversion.notes || undefined,
            })),
            items: itemList,
            purchases: purchases.rows,
            recipes: recipeList,
            menu: recipeList.filter((recipe) => {
                const dbRecipe = recipes.rows.find((r) => r.code === recipe.code);
                return dbRecipe ? (!dbRecipe.is_subrecipe || dbRecipe.is_menuitem) : false;
            }).map((recipe) => ({
                id: recipe.code,
                code: recipe.code,
                name: recipe.name,
                group: 'Menu',
                recipeId: recipe.code,
                portionQty: 1,
                portionUnitId: 'PCS',
                sellingPrice: 0,
                active: true,
            })),
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/recipes/bulk', async (req, res) => {
    const client = await pool.connect();
    try {
        const recipes = Array.isArray(req.body) ? req.body : req.body.recipes;
        if (!Array.isArray(recipes) || recipes.length === 0) {
            return res.status(400).json({ error: 'No recipe rows provided' });
        }

        await client.query('BEGIN');
        const imported = [];

        for (let recipeIndex = 0; recipeIndex < recipes.length; recipeIndex += 1) {
            const recipeInput = recipes[recipeIndex];
            const recipeName = String(recipeInput.recipeName || '').trim();
            if (!recipeName) throw new Error(`Recipe ${recipeIndex + 1}: Recipe name is required`);

            const ingredients = Array.isArray(recipeInput.ingredients) ? recipeInput.ingredients : [];
            if (ingredients.length === 0) throw new Error(`Recipe "${recipeName}": no ingredient rows found`);

            const existingRecipe = await client.query(`
                SELECT recipe_code AS code FROM recipe
                WHERE LOWER(TRIM(recipe_name)) = LOWER(TRIM($1)) LIMIT 1
            `, [recipeName]);

            let recipeCode = existingRecipe.rows[0]?.code;
            if (!recipeCode) {
                const codeResult = await client.query(`
                    SELECT recipe_code FROM recipe
                    WHERE recipe_code ~ '^RCP-[0-9]+$'
                    ORDER BY CAST(SUBSTRING(recipe_code FROM '([0-9]+)$') AS INTEGER) DESC LIMIT 1
                `);
                const current = codeResult.rows[0]
                    ? Number(codeResult.rows[0].recipe_code.replace(/[^0-9]/g, ''))
                    : 0;
                recipeCode = `RCP-${String(current + 1).padStart(3, '0')}`;
                const menuName = /menu|plate|platter|main course|thali/i.test(recipeName);
                await client.query(`
                    INSERT INTO recipe (
                        recipe_code, recipe_name, is_subrecipe, is_menuitem,
                        remarks, is_active
                    ) VALUES ($1, $2, $3, $4, '', TRUE)
                `, [recipeCode, recipeName, !menuName, menuName]);
            } else {
                const menuName = /menu|plate|platter|main course|thali/i.test(recipeName);
                await client.query(`
                    UPDATE recipe SET
                        recipe_name=$1,
                        is_subrecipe=$2,
                        is_menuitem=$3
                    WHERE recipe_code=$4
                `, [recipeName, !menuName, menuName, recipeCode]);
            }

            const totalQuantity = Number(recipeInput.totalQuantity);
            if (!(totalQuantity > 0)) {
                throw new Error(`Recipe "${recipeName}": total quantity prepared must be greater than zero`);
            }

            await client.query(`
                UPDATE recipe SET yield_qty=$1, yield_unit_code='KG'
                WHERE recipe_code=$2
            `, [totalQuantity, recipeCode]);

            const batchKeyResult = await client.query(`
                SELECT batch_preparation_key FROM batch_preparation
                WHERE batch_preparation_key ~ '^BP-[0-9]+$'
                ORDER BY CAST(SUBSTRING(batch_preparation_key FROM '([0-9]+)$') AS INTEGER) DESC LIMIT 1
            `);
            const currentBatch = batchKeyResult.rows[0]
                ? Number(batchKeyResult.rows[0].batch_preparation_key.replace(/[^0-9]/g, ''))
                : 0;
            const batchKey = `BP-${String(currentBatch + 1).padStart(6, '0')}`;

            await client.query(`
                INSERT INTO batch_preparation (
                    batch_preparation_key, recipe_code, prep_date, total_quantity_prepared
                ) VALUES ($1, $2, $3, $4)
            `, [batchKey, recipeCode, recipeInput.prepDate, totalQuantity]);

            await client.query('DELETE FROM recipe_lines WHERE recipe_code=$1', [recipeCode]);
            const batchItems = [];
            for (let itemIndex = 0; itemIndex < ingredients.length; itemIndex += 1) {
                const ingredient = ingredients[itemIndex];
                const itemName = String(ingredient.itemName || '').trim();
                const quantity = Number(ingredient.quantity);

                if (!itemName) throw new Error(`Recipe "${recipeName}": ingredient name is required`);
                if (!(quantity > 0)) throw new Error(`Recipe "${recipeName}", item "${itemName}": quantity must be greater than zero`);

                let itemResult = await client.query(`
                    SELECT item_code AS code, base_unit AS unit FROM item_master
                    WHERE LOWER(TRIM(item_desc)) = LOWER(TRIM($1)) LIMIT 1
                `, [itemName]);

                if (itemResult.rows.length === 0) {
                    itemResult = await client.query(`
                        SELECT item_code AS code, base_unit AS unit FROM item_master
                        WHERE LOWER(item_desc) LIKE '%' || LOWER($1) || '%' LIMIT 1
                    `, [itemName]);
                }

                if (itemResult.rows.length === 0) {
                    const normalizedName = itemName.toLowerCase().replace(/[^a-z0-9]/g, '');
                    const allItems = await client.query(`
                        SELECT item_code AS code, item_desc, base_unit AS unit
                        FROM item_master
                    `);
                    const match = allItems.rows.find((item) =>
                        String(item.item_desc || '').toLowerCase().replace(/[^a-z0-9]/g, '') === normalizedName
                    );
                    if (match) itemResult = { rows: [match] };
                }

                if (itemResult.rows.length === 0) {
                    const itemCode = await generateNextItemCode(client);
                    const insertedItem = await client.query(`
                        INSERT INTO item_master (
                            item_code, item_desc, category, base_unit, is_active
                        ) VALUES ($1,$2,$3,'KG',TRUE)
                        RETURNING item_code AS code, base_unit AS unit
                    `, [itemCode, itemName, inferItemCategory(itemName)]);
                    itemResult = insertedItem;
                }

                const itemCode = itemResult.rows[0].code;
                const unitCode = normalizeUnitCode(itemResult.rows[0].unit);

                await client.query(`
                    INSERT INTO batch_preparation_items (
                        batch_preparation_key, item_code, quantity, unit_code
                    ) VALUES ($1,$2,$3,$4)
                    ON CONFLICT (batch_preparation_key, item_code) DO UPDATE SET
                        quantity=EXCLUDED.quantity, unit_code=EXCLUDED.unit_code
                `, [batchKey, itemCode, quantity, unitCode]);

                await client.query(`
                    INSERT INTO recipe_lines (
                        recipe_code, line_index, source_type, item_code, quantity, unit_code
                    ) VALUES ($1,$2,'item',$3,$4,$5)
                `, [recipeCode, itemIndex, itemCode, quantity, unitCode]);

                batchItems.push({ itemCode, itemName, quantity, unitCode });
            }

            imported.push({ recipeCode, recipeName, batchKey, totalQuantity, batchItems });
        }

        await client.query('COMMIT');
        res.status(201).json({ imported: imported.length, recipes: imported });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.post('/api/conversions', async (req, res) => {
    try {
        const c = req.body;
        const fromUnit = normalizeUnitCode(c.fromUnitId);
        const toUnit = normalizeUnitCode(c.toUnitId);
        const factor = Number(c.factor);
        if (!(factor > 0)) throw new Error('Conversion factor must be greater than zero');
        if (fromUnit === toUnit) throw new Error('From and to units must be different');

        const key = `C-${String(c.id || '').replace(/^C-/, '').trim() || `${fromUnit}-${toUnit}`}-${c.itemId || 'GLOBAL'}`.replace(/[^A-Z0-9_-]/gi, '-').slice(0, 50);
        const itemCode = c.itemId ? String(c.itemId).trim() : null;
        if (itemCode) {
            const itemExists = await pool.query('SELECT 1 FROM item_master WHERE item_code=$1', [itemCode]);
            if (itemExists.rows.length === 0) throw new Error('Selected item was not found');
        }

        const result = await pool.query(`
            INSERT INTO unit_conversion (
                conversion_key, from_unit_code, to_unit_code, factor, item_code, notes
            ) VALUES ($1,$2,$3,$4,$5,$6)
            ON CONFLICT (conversion_key) DO UPDATE SET
                from_unit_code=EXCLUDED.from_unit_code,
                to_unit_code=EXCLUDED.to_unit_code,
                factor=EXCLUDED.factor,
                item_code=EXCLUDED.item_code,
                notes=EXCLUDED.notes
            RETURNING conversion_key AS id, from_unit_code AS "fromUnitId",
                to_unit_code AS "toUnitId", factor, item_code AS "itemId", notes
        `, [key, fromUnit, toUnit, factor, itemCode, c.notes || null]);
        res.status(201).json(result.rows[0]);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/conversions/:id', async (req, res) => {
    try {
        const c = req.body;
        const fromUnit = normalizeUnitCode(c.fromUnitId);
        const toUnit = normalizeUnitCode(c.toUnitId);
        const factor = Number(c.factor);
        if (!(factor > 0)) throw new Error('Conversion factor must be greater than zero');
        if (fromUnit === toUnit) throw new Error('From and to units must be different');

        const itemCode = c.itemId ? String(c.itemId).trim() : null;
        const result = await pool.query(`
            UPDATE unit_conversion SET
                from_unit_code=$1, to_unit_code=$2, factor=$3,
                item_code=$4, notes=$5
            WHERE conversion_key=$6
            RETURNING conversion_key AS id, from_unit_code AS "fromUnitId",
                to_unit_code AS "toUnitId", factor, item_code AS "itemId", notes
        `, [fromUnit, toUnit, factor, itemCode, c.notes || null, req.params.id]);

        if (result.rows.length === 0) return res.status(404).json({ error: 'Unit conversion not found' });
        res.json(result.rows[0]);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/conversions/:id', async (req, res) => {
    try {
        const result = await pool.query(
            'DELETE FROM unit_conversion WHERE conversion_key=$1 RETURNING conversion_key',
            [req.params.id],
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Unit conversion not found' });
        res.json({ deleted: true, id: req.params.id });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

const ensureRecipeSchema = async () => {
    await pool.query(`ALTER TABLE recipe ADD COLUMN IF NOT EXISTS yield_qty NUMERIC(18,3)`);
    await pool.query(`ALTER TABLE recipe ADD COLUMN IF NOT EXISTS yield_unit_code VARCHAR(20)`);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS recipe_lines (
            recipe_code VARCHAR(50) NOT NULL REFERENCES recipe(recipe_code) ON DELETE CASCADE,
            line_index INTEGER NOT NULL,
            source_type VARCHAR(20) NOT NULL CHECK (source_type IN ('item', 'recipe')),
            item_code VARCHAR(50) REFERENCES item_master(item_code),
            component_recipe_code VARCHAR(50) REFERENCES recipe(recipe_code),
            quantity NUMERIC(18,3) NOT NULL CHECK (quantity > 0),
            unit_code VARCHAR(20) NOT NULL REFERENCES units(code),
            PRIMARY KEY (recipe_code, line_index)
        )
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS unit_conversion (
            conversion_key VARCHAR(50) PRIMARY KEY,
            from_unit_code VARCHAR(20) NOT NULL REFERENCES units(code),
            to_unit_code VARCHAR(20) NOT NULL REFERENCES units(code),
            factor NUMERIC(18,6) NOT NULL CHECK (factor > 0),
            item_code VARCHAR(50) REFERENCES item_master(item_code),
            notes TEXT
        )
    `);
    await pool.query(`
        INSERT INTO unit_conversion (conversion_key, from_unit_code, to_unit_code, factor, notes)
        VALUES
            ('C-KG-G', 'KG', 'G', 1000, '1 kilogram = 1000 grams'),
            ('C-G-KG', 'G', 'KG', 0.001, '1 gram = 0.001 kilogram'),
            ('C-LTR-ML', 'LTR', 'ML', 1000, '1 litre = 1000 millilitres'),
            ('C-ML-LTR', 'ML', 'LTR', 0.001, '1 millilitre = 0.001 litre')
        ON CONFLICT (conversion_key) DO UPDATE SET
            from_unit_code=EXCLUDED.from_unit_code,
            to_unit_code=EXCLUDED.to_unit_code,
            factor=EXCLUDED.factor,
            notes=EXCLUDED.notes
    `);
};

ensureRecipeSchema()
    .then(() => app.listen(port, () => {
        console.log(`Recipe API listening on http://localhost:${port}`);
    }))
    .catch((error) => {
        console.error('Failed to initialize recipe schema:', error);
        process.exit(1);
    });
