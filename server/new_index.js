import express from 'express';
import cors from 'cors';
import pg from 'pg';

const { Pool } = pg;
const app = express();
const port = 3001;

app.use(cors());
app.use(express.json());

const pool = new Pool(
    process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL }
        : {
            host: 'localhost',
            port: 5432,
            user: 'postgres',
            password: '',
            database: 'dps_recipe',
        },
);

const normalizeUnitCode = (unit) => {
    const value = String(unit || 'KG').trim().toUpperCase();
    return {
        'U-KG': 'KG', KG: 'KG', 'U-G': 'G', G: 'G',
        'U-L': 'LTR', L: 'LTR', LTR: 'LTR', 'U-ML': 'ML', ML: 'ML',
        'U-PCS': 'PCS', PCS: 'PCS', 'U-BUNCH': 'BNCH', BNCH: 'BNCH',
        'U-PLT': 'PLT', 'U-PLATE': 'PLT', PLT: 'PLT',
    }[value] || value;
};

const generateNextMenuCode = async (client) => {
    const result = await client.query(`
        SELECT menu_code FROM menu_master
        WHERE menu_code ~ '^MNU-[0-9]+$'
        ORDER BY CAST(SUBSTRING(menu_code FROM '([0-9]+)$') AS INTEGER) DESC
        LIMIT 1
    `);
    const current = result.rows[0]
        ? Number(result.rows[0].menu_code.replace(/[^0-9]/g, ''))
        : 0;
    return `MNU-${String(current + 1).padStart(3, '0')}`;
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
        await pool.query(`ALTER TABLE units ADD COLUMN IF NOT EXISTS kind VARCHAR(20)`);
        await pool.query(`
            UPDATE units SET kind = CASE
                WHEN UPPER(code) IN ('KG', 'G') THEN 'weight'
                WHEN UPPER(code) IN ('LTR', 'L', 'ML') THEN 'volume'
                ELSE 'count'
            END
            WHERE kind IS NULL
        `);
        const result = await pool.query(`
            SELECT code AS id, code, name, kind, is_base AS "isBase"
            FROM units ORDER BY code
        `);
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

const generateNextUnitCode = async (client) => {
    const result = await client.query(`
        SELECT code FROM units
        WHERE code ~ '^U-[0-9]+$'
        ORDER BY CAST(SUBSTRING(code FROM '([0-9]+)$') AS INTEGER) DESC
        LIMIT 1
    `);
    const current = result.rows[0]
        ? Number(result.rows[0].code.replace(/[^0-9]/g, ''))
        : 0;
    return `U-${String(current + 1).padStart(3, '0')}`;
};

app.post('/api/units', async (req, res) => {
    try {
        const unit = req.body;
        const name = String(unit.name || '').trim();
        if (!name) return res.status(400).json({ error: 'Unit name is required' });

        const nameMatch = await pool.query(`
            SELECT code FROM units WHERE LOWER(TRIM(name))=LOWER(TRIM($1)) LIMIT 1
        `, [name]);
        if (nameMatch.rows.length > 0) {
            return res.status(409).json({
                error: `Duplicate unit name: "${name}" already exists (${nameMatch.rows[0].code}).`,
            });
        }

        let code = String(unit.code || '').trim().toUpperCase();
        if (code) {
            const codeMatch = await pool.query(`
                SELECT code FROM units WHERE LOWER(TRIM(code))=LOWER(TRIM($1)) LIMIT 1
            `, [code]);
            if (codeMatch.rows.length > 0) {
                return res.status(409).json({
                    error: `Duplicate unit code: "${code}" already exists.`,
                });
            }
        } else {
            code = await generateNextUnitCode(pool);
        }

        await pool.query(`ALTER TABLE units ADD COLUMN IF NOT EXISTS kind VARCHAR(20)`);
        const kind = ['weight', 'volume', 'count'].includes(unit.kind) ? unit.kind : 'count';
        await pool.query(`
            INSERT INTO units (code, name, kind, is_base)
            VALUES ($1,$2,$3,$4)
            ON CONFLICT (code) DO NOTHING
        `, [code, name, kind, unit.isBase === true]);

        res.status(201).json({ id: code, code, name, kind, isBase: unit.isBase === true });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/units/:code', async (req, res) => {
    try {
        const existingCode = req.params.code;
        const name = String(req.body.name || '').trim();
        const code = String(req.body.code || existingCode).trim().toUpperCase();
        if (!name) return res.status(400).json({ error: 'Unit name is required' });

        const duplicateName = await pool.query(`
            SELECT code FROM units
            WHERE LOWER(TRIM(name))=LOWER(TRIM($1))
              AND LOWER(TRIM(code))<>LOWER(TRIM($2))
            LIMIT 1
        `, [name, existingCode]);
        if (duplicateName.rows.length > 0) {
            return res.status(409).json({
                error: `Duplicate unit name: "${name}" already exists (${duplicateName.rows[0].code}).`,
            });
        }

        if (code !== existingCode) {
            const duplicateCode = await pool.query(`
                SELECT code FROM units WHERE LOWER(TRIM(code))=LOWER(TRIM($1)) LIMIT 1
            `, [code]);
            if (duplicateCode.rows.length > 0) {
                return res.status(409).json({ error: `Duplicate unit code: "${code}" already exists.` });
            }
        }

        const kind = ['weight', 'volume', 'count'].includes(req.body.kind) ? req.body.kind : 'count';
        const result = await pool.query(`
            UPDATE units SET name=$1, kind=$2, is_base=$3
            WHERE code=$4
            RETURNING code AS id, code, name, kind, is_base AS "isBase"
        `, [name, kind, req.body.isBase === true, code]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Unit not found' });
        res.json(result.rows[0]);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/units/:code', async (req, res) => {
    try {
        const code = req.params.code;
        const [items, purchases, batches, recipeLines, conversions] = await Promise.all([
            pool.query('SELECT 1 FROM item_master WHERE base_unit=$1 LIMIT 1', [code]),
            pool.query('SELECT 1 FROM purchase WHERE unit_code=$1 LIMIT 1', [code]),
            pool.query('SELECT 1 FROM batch_preparation_items WHERE unit_code=$1 LIMIT 1', [code]),
            pool.query('SELECT 1 FROM recipe_lines WHERE unit_code=$1 LIMIT 1', [code]),
            pool.query('SELECT 1 FROM unit_conversion WHERE from_unit_code=$1 OR to_unit_code=$1 LIMIT 1', [code]),
        ]);

        const usages = [];
        if (items.rows.length) usages.push('items');
        if (purchases.rows.length) usages.push('purchases');
        if (batches.rows.length) usages.push('batches');
        if (recipeLines.rows.length) usages.push('recipes');
        if (conversions.rows.length) usages.push('unit conversions');
        if (usages.length > 0) {
            return res.status(409).json({
                error: `Cannot delete unit ${code}: it is used by ${usages.join(', ')}.`,
            });
        }

        const result = await pool.query('DELETE FROM units WHERE code=$1 RETURNING code', [code]);
        if (result.rows.length === 0) return res.status(404).json({ error: 'Unit not found' });
        res.json({ deleted: true, code });
    } catch (error) {
        res.status(400).json({ error: error.message });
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
        const name = String(item.name || item.itemDesc || '').trim();
        if (!name) {
            return res.status(400).json({ error: 'Item description is required' });
        }

        const existingName = await pool.query(`
            SELECT item_code AS code
            FROM item_master
            WHERE LOWER(TRIM(item_desc)) = LOWER(TRIM($1))
            LIMIT 1
        `, [name]);
        if (existingName.rows.length > 0) {
            const code = existingName.rows[0].code;
            return res.status(409).json({
                error: `Duplicate item name: "${name}" already exists (${code}).`,
            });
        }

        const requestedCode = String(item.code || item.itemCode || '').trim();
        if (requestedCode) {
            const existingCode = await pool.query(`
                SELECT item_code AS code
                FROM item_master
                WHERE LOWER(TRIM(item_code)) = LOWER(TRIM($1))
                LIMIT 1
            `, [requestedCode]);
            if (existingCode.rows.length > 0) {
                return res.status(409).json({
                    error: `Duplicate item code: "${requestedCode}" already exists.`,
                });
            }
        }

        const code = requestedCode || await generateNextItemCode(pool);

        const result = await pool.query(`
      INSERT INTO item_master (item_code, item_desc, category, base_unit, is_active)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING item_code AS code, item_desc AS name, category,
                base_unit AS "baseUnitId", is_active AS active
    `, [code, name, item.category || inferItemCategory(name), normalizeUnitCode(item.baseUnitId || item.baseUnit), item.active !== false]);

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
        const name = String(item.name || item.itemDesc || '').trim();
        if (!name) {
            return res.status(400).json({ error: 'Item description is required' });
        }

        const duplicateName = await pool.query(`
            SELECT item_code AS code
            FROM item_master
            WHERE LOWER(TRIM(item_desc)) = LOWER(TRIM($1))
              AND LOWER(TRIM(item_code)) <> LOWER(TRIM($2))
            LIMIT 1
        `, [name, req.params.code]);
        if (duplicateName.rows.length > 0) {
            return res.status(409).json({
                error: `Duplicate item name: "${name}" already exists (${duplicateName.rows[0].code}).`,
            });
        }

        const result = await pool.query(`
      UPDATE item_master SET
        item_desc = $2, category = $3, base_unit = $4, is_active = $5
      WHERE item_code = $1
      RETURNING item_code AS code, item_desc AS name, category,
                base_unit AS "baseUnitId", is_active AS active
    `, [req.params.code, name, item.category || 'General', normalizeUnitCode(item.baseUnitId || item.baseUnit), item.active !== false]);

        if (result.rows.length === 0) return res.status(404).json({ error: 'Item not found' });
        res.json({ id: result.rows[0].code, code: result.rows[0].code, name: result.rows[0].name, kind: 'raw', category: result.rows[0].category, baseUnitId: result.rows[0].baseUnitId, purchaseUnitId: result.rows[0].baseUnitId, minStock: 0, active: result.rows[0].active });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/items/:code', async (req, res) => {
    try {
        const code = req.params.code;
        const [purchases, recipeUsages, batchItems, conversions] = await Promise.all([
            pool.query('SELECT 1 FROM purchase WHERE item_code=$1 LIMIT 1', [code]),
            pool.query(`
                SELECT DISTINCT r.recipe_code AS code, r.recipe_name AS name,
                    CASE
                        WHEN r.is_menuitem THEN 'menu'
                        WHEN r.is_subrecipe THEN 'component'
                        ELSE 'recipe'
                    END AS kind
                FROM recipe r
                WHERE EXISTS (
                    SELECT 1 FROM recipe_lines rl
                    WHERE rl.recipe_code=r.recipe_code AND rl.item_code=$1
                )
                OR EXISTS (
                    SELECT 1
                    FROM batch_recipe_lines brl
                    JOIN batch_preparation bp
                      ON bp.batch_preparation_key=brl.batch_preparation_key
                    WHERE bp.recipe_code=r.recipe_code AND brl.item_code=$1
                )
                OR EXISTS (
                    SELECT 1
                    FROM batch_preparation_items bpi
                    JOIN batch_preparation bp
                      ON bp.batch_preparation_key=bpi.batch_preparation_key
                    WHERE bp.recipe_code=r.recipe_code AND bpi.item_code=$1
                )
                ORDER BY kind, name, code
            `, [code]),
            pool.query('SELECT 1 FROM batch_preparation_items WHERE item_code=$1 LIMIT 1', [code]),
            pool.query('SELECT 1 FROM unit_conversion WHERE item_code=$1 LIMIT 1', [code]),
        ]);

        const usages = [];
        if (purchases.rows.length) usages.push('purchase records');
        const menuRecipes = recipeUsages.rows.filter((recipe) => recipe.kind === 'menu');
        const componentRecipes = recipeUsages.rows.filter((recipe) => recipe.kind === 'component');
        const otherRecipes = recipeUsages.rows.filter(
            (recipe) => recipe.kind !== 'menu' && recipe.kind !== 'component',
        );
        if (menuRecipes.length) {
            usages.push(`menu recipes: ${menuRecipes.map((recipe) => `${recipe.name} (${recipe.code})`).join(', ')}`);
        }
        if (componentRecipes.length) {
            usages.push(`component recipes: ${componentRecipes.map((recipe) => `${recipe.name} (${recipe.code})`).join(', ')}`);
        }
        if (otherRecipes.length) {
            usages.push(`recipes: ${otherRecipes.map((recipe) => `${recipe.name} (${recipe.code})`).join(', ')}`);
        }
        if (batchItems.rows.length) usages.push('preparation batches');
        if (conversions.rows.length) usages.push('unit conversions');

        if (usages.length > 0) {
            return res.status(409).json({
                error: `Cannot delete item ${code}: it is used by ${usages.join(', ')}.`,
            });
        }

        const result = await pool.query('DELETE FROM item_master WHERE item_code=$1 RETURNING item_code', [code]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Item not found' });
        }
        res.json({ deleted: true, code });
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
        const itemCode = p.itemCode || p.itemId;
        const unitCode = normalizeUnitCode(p.unitCode || p.unitId || 'KG');
        if (!itemCode) throw new Error('Item was not found in Item Master');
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

app.delete('/api/purchases/:id', async (req, res) => {
    try {
        const result = await pool.query(
            'DELETE FROM purchase WHERE purchase_id=$1 RETURNING purchase_id',
            [req.params.id],
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Purchase not found' });
        res.json({ deleted: true, id: result.rows[0].purchase_id });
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

app.post('/api/menu', async (req, res) => {
    const client = await pool.connect();
    try {
        const name = String(req.body.name || '').trim();
        const portionQty = Number(req.body.portionQty);
        const portionUnitCode = normalizeUnitCode(req.body.portionUnitId || 'PCS');
        const sellingPrice = Number(req.body.sellingPrice ?? 0);

        if (!name) return res.status(400).json({ error: 'Menu name is required' });
        if (!(portionQty > 0)) return res.status(400).json({ error: 'Portion quantity must be greater than zero' });
        if (sellingPrice < 0) return res.status(400).json({ error: 'Selling price cannot be negative' });

        await client.query('BEGIN');
        await client.query('LOCK TABLE menu_master IN SHARE ROW EXCLUSIVE MODE');

        const duplicateName = await client.query(`
            SELECT menu_code AS code FROM menu_master
            WHERE LOWER(TRIM(menu_name))=LOWER(TRIM($1)) LIMIT 1
        `, [name]);
        if (duplicateName.rows.length > 0) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: `Duplicate menu item: "${name}" already exists (${duplicateName.rows[0].code}).` });
        }

        const code = await generateNextMenuCode(client);

        const result = await client.query(`
            INSERT INTO menu_master (
                menu_code, menu_name, recipe_code, portion_qty,
                portion_unit_code, selling_price, is_active
            ) VALUES ($1,$2,NULL,$3,$4,$5,$6)
            RETURNING menu_code AS id, menu_code AS code, menu_name AS name,
                recipe_code AS "recipeId", portion_qty AS "portionQty",
                portion_unit_code AS "portionUnitId", selling_price AS "sellingPrice",
                is_active AS active
        `, [code, name, portionQty, portionUnitCode, sellingPrice, req.body.active !== false]);

        if (sellingPrice > 0) {
            await client.query('INSERT INTO menu_price_history (menu_code, price) VALUES ($1,$2)', [code, sellingPrice]);
        }
        await client.query('COMMIT');
        res.status(201).json({ ...result.rows[0], priceHistory: [] });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.post('/api/menu/bulk', async (req, res) => {
    const menus = Array.isArray(req.body) ? req.body : req.body.menus;
    if (!Array.isArray(menus) || menus.length === 0) {
        return res.status(400).json({ error: 'No menu rows provided' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('LOCK TABLE menu_master IN SHARE ROW EXCLUSIVE MODE');

        const imported = [];
        const importedNames = new Set();

        for (let index = 0; index < menus.length; index += 1) {
            const menu = menus[index];
            const rowNumber = index + 2;
            const name = String(menu.name || '').trim();
            const portionQty = Number(menu.portionQty);
            const sellingPrice = Number(menu.sellingPrice ?? 0);
            const rawPortionUnit = String(
                menu.portionUnitId || menu.portionUnit || '',
            ).trim();

            if (!name) throw new Error(`Row ${rowNumber}: Menu name is required`);
            if (!Number.isFinite(portionQty) || !(portionQty > 0)) {
                throw new Error(`Row ${rowNumber}: Portion quantity must be greater than zero`);
            }
            if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
                throw new Error(`Row ${rowNumber}: Selling price must be zero or greater`);
            }
            if (!rawPortionUnit) {
                throw new Error(`Row ${rowNumber}: Portion unit is required`);
            }
            const portionUnitCode = normalizeUnitCode(rawPortionUnit);
            const normalizedName = name.toLowerCase();
            if (importedNames.has(normalizedName)) {
                throw new Error(`Row ${rowNumber}: Duplicate menu name "${name}" in the import`);
            }
            importedNames.add(normalizedName);

            const duplicateName = await client.query(`
                SELECT menu_code FROM menu_master
                WHERE LOWER(TRIM(menu_name))=LOWER(TRIM($1))
                LIMIT 1
            `, [name]);
            if (duplicateName.rows.length > 0) {
                throw new Error(
                    `Row ${rowNumber}: Menu item "${name}" already exists (${duplicateName.rows[0].menu_code}).`,
                );
            }

            const unitResult = await client.query(
                'SELECT code FROM units WHERE UPPER(code)=UPPER($1) LIMIT 1',
                [portionUnitCode],
            );
            if (unitResult.rows.length === 0) {
                throw new Error(`Row ${rowNumber}: Unknown portion unit "${portionUnitCode}"`);
            }

            const code = await generateNextMenuCode(client);
            const result = await client.query(`
                INSERT INTO menu_master (
                    menu_code, menu_name, recipe_code, portion_qty,
                    portion_unit_code, selling_price, is_active
                ) VALUES ($1,$2,NULL,$3,$4,$5,TRUE)
                RETURNING menu_code AS id, menu_code AS code, menu_name AS name,
                    recipe_code AS "recipeId", portion_qty AS "portionQty",
                    portion_unit_code AS "portionUnitId", selling_price AS "sellingPrice",
                    is_active AS active
            `, [code, name, portionQty, unitResult.rows[0].code, sellingPrice]);

            if (sellingPrice > 0) {
                await client.query(
                    'INSERT INTO menu_price_history (menu_code, price) VALUES ($1,$2)',
                    [code, sellingPrice],
                );
            }
            imported.push(result.rows[0]);
        }

        await client.query('COMMIT');
        res.status(201).json({ imported: imported.length, menus: imported });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.put('/api/menu/:code', async (req, res) => {
    try {
        const code = req.params.code;
        const name = String(req.body.name || '').trim();
        const portionQty = Number(req.body.portionQty);
        const portionUnitCode = normalizeUnitCode(req.body.portionUnitId || 'PCS');
        const sellingPrice = Number(req.body.sellingPrice ?? 0);
        if (!name) return res.status(400).json({ error: 'Menu name is required' });
        if (!(portionQty > 0)) return res.status(400).json({ error: 'Portion quantity must be greater than zero' });
        if (sellingPrice < 0) return res.status(400).json({ error: 'Selling price cannot be negative' });

        const duplicateName = await pool.query(`
            SELECT menu_code AS code FROM menu_master
            WHERE LOWER(TRIM(menu_name))=LOWER(TRIM($1)) AND menu_code<>$2 LIMIT 1
        `, [name, code]);
        if (duplicateName.rows.length > 0) {
            return res.status(409).json({ error: `Duplicate menu item: "${name}" already exists (${duplicateName.rows[0].code}).` });
        }

        const oldPriceResult = await pool.query('SELECT selling_price FROM menu_master WHERE menu_code=$1', [code]);
        if (oldPriceResult.rows.length === 0) return res.status(404).json({ error: 'Menu item not found' });
        const result = await pool.query(`
            UPDATE menu_master SET menu_name=$1, portion_qty=$2, portion_unit_code=$3,
                selling_price=$4, is_active=$5
            WHERE menu_code=$6
            RETURNING menu_code AS id, menu_code AS code, menu_name AS name,
                recipe_code AS "recipeId", portion_qty AS "portionQty",
                portion_unit_code AS "portionUnitId", selling_price AS "sellingPrice",
                is_active AS active
        `, [name, portionQty, portionUnitCode, sellingPrice, req.body.active !== false, code]);

        if (Number(oldPriceResult.rows[0].selling_price) !== sellingPrice) {
            await pool.query('INSERT INTO menu_price_history (menu_code, price) VALUES ($1,$2)', [code, sellingPrice]);
        }
        res.json(result.rows[0]);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/menu/:code', async (req, res) => {
    try {
        const linked = await pool.query('SELECT recipe_code FROM menu_master WHERE menu_code=$1 AND recipe_code IS NOT NULL', [req.params.code]);
        if (linked.rows.length > 0) {
            return res.status(409).json({ error: `Cannot delete ${req.params.code}: a menu recipe has been generated from it.` });
        }
        const result = await pool.query(
            'DELETE FROM menu_master WHERE menu_code=$1 RETURNING menu_code',
            [req.params.code],
        );
        if (result.rows.length === 0) return res.status(404).json({ error: 'Menu item not found' });
        res.json({ deleted: true, code: req.params.code });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.delete('/api/recipes/:code', async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const recipe = await client.query(
            `SELECT recipe_code, is_subrecipe FROM recipe WHERE recipe_code=$1 FOR UPDATE`,
            [req.params.code],
        );
        if (recipe.rows.length === 0) throw new Error('Recipe not found');
        const references = await client.query(`
            SELECT recipe_code FROM recipe_lines
            WHERE component_recipe_code=$1 AND recipe_code<>$1
            LIMIT 1
        `, [req.params.code]);
        if (references.rows.length > 0) {
            throw new Error('Cannot delete this recipe because another recipe uses it.');
        }
        // Remove only the recipe. Keep the menu master available for a replacement recipe.
        await client.query('UPDATE menu_master SET recipe_code=NULL WHERE recipe_code=$1', [req.params.code]);
        await client.query('DELETE FROM batch_preparation WHERE recipe_code=$1', [req.params.code]);
        await client.query('DELETE FROM recipe_lines WHERE recipe_code=$1', [req.params.code]);
        await client.query('DELETE FROM recipe WHERE recipe_code=$1', [req.params.code]);
        await client.query('COMMIT');
        res.json({ deleted: true, code: req.params.code });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.delete('/api/recipes/:code/batches/:batchId', async (req, res) => {
    try {
        const result = await pool.query(`
            DELETE FROM batch_preparation
            WHERE batch_preparation_key=$1 AND recipe_code=$2
            RETURNING batch_preparation_key
        `, [req.params.batchId, req.params.code]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Batch not found for this component recipe' });
        }
        res.json({ deleted: true, code: req.params.code, batchId: req.params.batchId });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

app.put('/api/recipes/:code/batches/:batchId', async (req, res) => {
    const client = await pool.connect();
    try {
        const quantity = Number(req.body.yieldQty);
        const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
        if (!(quantity > 0)) throw new Error('Batch yield must be greater than zero');
        if (!lines.some((line) => line.refId && Number(line.qty) > 0)) {
            throw new Error('Add at least one valid ingredient or component line for this batch');
        }
        await client.query('BEGIN');
        const batch = await client.query(`
            UPDATE batch_preparation
            SET prep_date=$1, total_quantity_prepared=$2, yield_unit_code=$3,
                batch_cost=$4, cost_per_kg=$5
            WHERE batch_preparation_key=$6 AND recipe_code=$7
            RETURNING batch_preparation_key
        `, [
            req.body.prepDate || new Date().toISOString().slice(0, 10),
            quantity, normalizeUnitCode(req.body.yieldUnitId),
            Number.isFinite(Number(req.body.batchCost)) ? Number(req.body.batchCost) : null,
            Number.isFinite(Number(req.body.costPerKg)) ? Number(req.body.costPerKg) : null,
            req.params.batchId, req.params.code,
        ]);
        if (batch.rows.length === 0) throw new Error('Batch not found for this component recipe');

        await client.query('DELETE FROM batch_recipe_lines WHERE batch_preparation_key=$1', [req.params.batchId]);
        await client.query('DELETE FROM batch_preparation_items WHERE batch_preparation_key=$1', [req.params.batchId]);
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            const qty = Number(line.qty);
            if (!line.refId || !(qty > 0)) continue;
            const unit = normalizeUnitCode(line.unitId);
            if (line.source === 'recipe') {
                await client.query(`
                    INSERT INTO batch_recipe_lines (
                        batch_preparation_key,line_index,source_type,component_recipe_code,quantity,unit_code
                    ) VALUES ($1,$2,'recipe',$3,$4,$5)
                `, [req.params.batchId, index, line.refId, qty, unit]);
            } else {
                await client.query(`
                    INSERT INTO batch_recipe_lines (
                        batch_preparation_key,line_index,source_type,item_code,quantity,unit_code
                    ) VALUES ($1,$2,'item',$3,$4,$5)
                `, [req.params.batchId, index, line.refId, qty, unit]);
                await client.query(`
                    INSERT INTO batch_preparation_items (batch_preparation_key,item_code,quantity,unit_code)
                    VALUES ($1,$2,$3,$4)
                `, [req.params.batchId, line.refId, qty, unit]);
            }
        }

        // Keep the current recipe definition aligned with the most recently edited batch;
        // historical batches retain their own lines and cost snapshots.
        await client.query(`
            UPDATE recipe SET yield_qty=$1,yield_unit_code=$2 WHERE recipe_code=$3
        `, [quantity, normalizeUnitCode(req.body.yieldUnitId), req.params.code]);
        await client.query('DELETE FROM recipe_lines WHERE recipe_code=$1', [req.params.code]);
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            const qty = Number(line.qty);
            if (!line.refId || !(qty > 0)) continue;
            if (line.source === 'recipe') {
                await client.query(`
                    INSERT INTO recipe_lines (recipe_code,line_index,source_type,component_recipe_code,quantity,unit_code)
                    VALUES ($1,$2,'recipe',$3,$4,$5)
                `, [req.params.code, index, line.refId, qty, normalizeUnitCode(line.unitId)]);
            } else {
                await client.query(`
                    INSERT INTO recipe_lines (recipe_code,line_index,source_type,item_code,quantity,unit_code)
                    VALUES ($1,$2,'item',$3,$4,$5)
                `, [req.params.code, index, line.refId, qty, normalizeUnitCode(line.unitId)]);
            }
        }
        await client.query('COMMIT');
        res.json({ code: req.params.code, batchId: req.params.batchId });
    } catch (error) {
        await client.query('ROLLBACK');
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.post('/api/recipes', async (req, res) => {
    const client = await pool.connect();
    try {
        const r = req.body;
        const name = String(r.name || r.recipeName || '').trim();
        if (!name) throw new Error('Recipe name is required');

        const recipeKind = r.kind || 'sub';
        if (recipeKind === 'menu') {
            const menuMasterId = String(r.menuMasterId || r.menuMasterCode || req.params.code).trim();
            if (!menuMasterId) throw new Error('Select a menu master ID');
            const masterResult = await pool.query(`SELECT menu_code, recipe_code FROM menu_master WHERE menu_code=$1`, [menuMasterId]);
            if (masterResult.rows.length === 0) throw new Error('Selected menu master was not found');
            if (masterResult.rows[0].recipe_code && masterResult.rows[0].recipe_code !== req.params.code) {
                throw new Error(`Menu master ${menuMasterId} already has a menu recipe`);
            }
            r.code = menuMasterId;
        }

        await client.query('BEGIN');

        const existingComponent = (r.kind || 'sub') === 'sub'
            ? await client.query(`
                SELECT recipe_code AS code FROM recipe
                WHERE LOWER(TRIM(recipe_name)) = LOWER(TRIM($1))
                  AND is_subrecipe = TRUE
                ORDER BY recipe_code
                LIMIT 1
            `, [name])
            : { rows: [] };
        const existingCode = existingComponent.rows[0]?.code;
        let code = existingCode || String(r.code || r.recipeCode || '').trim();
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

        const yieldQty = Number(r.yieldQty);
        if (recipeKind === 'sub' && !(yieldQty > 0)) {
            throw new Error('Batch yield must be greater than zero');
        }

        let batchKey = null;
        if (existingCode) {
            await client.query(`
                UPDATE recipe SET yield_qty=$1, yield_unit_code=$2
                WHERE recipe_code=$3
            `, [yieldQty, normalizeUnitCode(r.yieldUnitId), code]);
        } else {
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
                code, name, recipeKind === 'sub', recipeKind === 'menu',
                r.notes || r.remarks || '', r.isActive ?? true,
                yieldQty > 0 ? yieldQty : 1, normalizeUnitCode(r.yieldUnitId),
            ]);
            if (recipeKind === 'menu') {
                await client.query(`UPDATE menu_master SET recipe_code=$1 WHERE menu_code=$2`, [code, r.menuMasterId || r.menuMasterCode || code]);
            }
        }

        if (recipeKind === 'sub') {
            const batchResult = await client.query(`
                SELECT batch_preparation_key FROM batch_preparation
                WHERE batch_preparation_key ~ '^BP-[0-9]+$'
                ORDER BY CAST(SUBSTRING(batch_preparation_key FROM '([0-9]+)$') AS INTEGER) DESC
                LIMIT 1
            `);
            const currentBatch = batchResult.rows[0]
                ? Number(batchResult.rows[0].batch_preparation_key.replace(/[^0-9]/g, ''))
                : 0;
            batchKey = `BP-${String(currentBatch + 1).padStart(6, '0')}`;
            await client.query(`
                INSERT INTO batch_preparation (
                    batch_preparation_key, recipe_code, prep_date,
                    total_quantity_prepared, yield_unit_code, batch_cost, cost_per_kg
                ) VALUES ($1,$2,$3,$4,$5,$6,$7)
            `, [
                batchKey, code, r.prepDate || new Date().toISOString().slice(0, 10),
                yieldQty, normalizeUnitCode(r.yieldUnitId),
                Number.isFinite(Number(r.batchCost)) ? Number(r.batchCost) : null,
                Number.isFinite(Number(r.costPerKg)) ? Number(r.costPerKg) : null,
            ]);
        }

        await client.query('DELETE FROM recipe_lines WHERE recipe_code = $1', [code]);
        const lines = Array.isArray(r.lines) ? r.lines : [];
        if (recipeKind === 'sub' && !lines.some((line) => line.refId && Number(line.qty) > 0)) {
            throw new Error('Add at least one valid ingredient or component line for this batch');
        }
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
                if (batchKey) {
                    await client.query(`
                        INSERT INTO batch_recipe_lines (
                            batch_preparation_key, line_index, source_type,
                            component_recipe_code, quantity, unit_code
                        ) VALUES ($1,$2,'recipe',$3,$4,$5)
                    `, [batchKey, index, line.refId, quantity, normalizeUnitCode(line.unitId)]);
                }
            } else {
                await client.query(`
                    INSERT INTO recipe_lines (
                        recipe_code, line_index, source_type, item_code,
                        quantity, unit_code
                    ) VALUES ($1,$2,'item',$3,$4,$5)
                `, [code, index, line.refId, quantity, normalizeUnitCode(line.unitId)]);

                if (batchKey) {
                    await client.query(`
                        INSERT INTO batch_recipe_lines (
                            batch_preparation_key, line_index, source_type,
                            item_code, quantity, unit_code
                        ) VALUES ($1,$2,'item',$3,$4,$5)
                    `, [batchKey, index, line.refId, quantity, normalizeUnitCode(line.unitId)]);
                    await client.query(`
                        INSERT INTO batch_preparation_items (
                            batch_preparation_key, item_code, quantity, unit_code
                        ) VALUES ($1,$2,$3,$4)
                        ON CONFLICT (batch_preparation_key, item_code) DO UPDATE SET
                            quantity=EXCLUDED.quantity, unit_code=EXCLUDED.unit_code
                    `, [batchKey, line.refId, quantity, normalizeUnitCode(line.unitId)]);
                }
            }
        }

        await client.query('COMMIT');
        res.status(201).json({ code, name, batchId: batchKey, createdAsBatch: Boolean(existingCode) });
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
        let code = String(r.code || existingCode).trim();

        if ((r.kind || 'sub') === 'menu') {
            const menuMasterId = String(r.menuMasterId || r.menuMasterCode || existingCode).trim();
            if (!menuMasterId) throw new Error('Select a menu master ID');
            const masterResult = await pool.query(`SELECT menu_code, recipe_code FROM menu_master WHERE menu_code=$1`, [menuMasterId]);
            if (masterResult.rows.length === 0) throw new Error('Selected menu master was not found');
            if (masterResult.rows[0].recipe_code && masterResult.rows[0].recipe_code !== existingCode) {
                throw new Error(`Menu master ${menuMasterId} already has a menu recipe`);
            }
            code = menuMasterId;
        }

        await client.query('BEGIN');

        if ((r.kind || 'sub') === 'sub') {
            const duplicateName = await client.query(`
                SELECT recipe_code AS code FROM recipe
                WHERE is_subrecipe=TRUE
                  AND LOWER(TRIM(recipe_name))=LOWER(TRIM($1))
                  AND recipe_code<>$2
                LIMIT 1
            `, [name, req.params.code]);
            if (duplicateName.rows.length > 0) {
                throw new Error(
                    `Component recipe name "${name}" already exists (${duplicateName.rows[0].code}).`,
                );
            }
        }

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
        const [users, units, items, purchases, recipes, batches, batchItems, recipeLines, batchRecipeLines, conversions, menus, menuPriceHistory] = await Promise.all([
            pool.query(`SELECT id, name, username, password, role FROM users ORDER BY name`),
            pool.query(`
                SELECT code AS id, code, name,
                       CASE
                           WHEN UPPER(code) IN ('KG', 'G') THEN 'weight'
                           WHEN UPPER(code) IN ('LTR', 'L', 'ML') THEN 'volume'
                           ELSE 'count'
                       END AS kind,
                       is_base AS "isBase"
                FROM units ORDER BY code
            `),
            pool.query(`SELECT item_code AS code, item_desc AS name, category, base_unit AS "baseUnitId", is_active AS active FROM item_master ORDER BY item_code`),
            pool.query(`SELECT purchase_id AS id, purchase_id AS "batchNo", purchase_date AS date, '' AS supplier, item_code AS "itemId", quantity AS qty, unit_code AS "unitId", rate, 0 AS "taxPct", 0 AS "freight", 'usr-purchase' AS "createdBy" FROM purchase ORDER BY purchase_date DESC, purchase_id DESC`),
            pool.query(`SELECT recipe_code AS code, recipe_name AS name, is_subrecipe, is_menuitem, remarks, is_active, yield_qty, yield_unit_code FROM recipe ORDER BY recipe_code`),
            pool.query(`SELECT batch_preparation_key AS id, recipe_code AS "recipeCode", prep_date AS "madeAt", total_quantity_prepared AS qty, yield_unit_code AS "unitCode", batch_cost AS "batchCost", cost_per_kg AS "costPerKg" FROM batch_preparation ORDER BY prep_date DESC`),
            pool.query(`SELECT batch_preparation_key AS "batchKey", item_code AS "itemCode", quantity, unit_code AS "unitCode" FROM batch_preparation_items`),
            pool.query(`SELECT recipe_code AS "recipeCode", line_index AS "lineIndex", source_type AS "sourceType", item_code AS "itemCode", component_recipe_code AS "componentRecipeCode", quantity, unit_code AS "unitCode" FROM recipe_lines ORDER BY recipe_code, line_index`),
            pool.query(`SELECT batch_preparation_key AS "batchKey", line_index AS "lineIndex", source_type AS "sourceType", item_code AS "itemCode", component_recipe_code AS "componentRecipeCode", quantity, unit_code AS "unitCode" FROM batch_recipe_lines ORDER BY batch_preparation_key, line_index`),
            pool.query(`SELECT conversion_key AS id, from_unit_code AS "fromUnitId", to_unit_code AS "toUnitId", factor, item_code AS "itemId", notes FROM unit_conversion ORDER BY conversion_key`),
            pool.query(`SELECT menu_code AS id, menu_code AS code, menu_name AS name,
                           recipe_code AS "recipeId", portion_qty AS "portionQty",
                           portion_unit_code AS "portionUnitId", selling_price AS "sellingPrice",
                           is_active AS active
                       FROM menu_master ORDER BY menu_name`),
            pool.query(`SELECT id, menu_code AS "menuCode", price,
                           changed_at AS "changedAt"
                       FROM menu_price_history ORDER BY changed_at, id`),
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
                menuMasterId: recipe.is_menuitem ? recipe.code : undefined,
                yieldQty: Number(recipe.yield_qty ?? latestBatch?.qty ?? 1),
                yieldUnitId: recipe.yield_unit_code || 'KG',
                notes: recipe.remarks || '',
                sellingPrice: undefined,
                lines,
                batches: recipeBatches.map((batch) => ({
                    id: batch.id,
                    madeAt: batch.madeAt,
                    qty: Number(batch.qty),
                    unitId: batch.unitCode || recipe.yield_unit_code || 'KG',
                    batchCost: batch.batchCost == null ? undefined : Number(batch.batchCost),
                    costPerKg: batch.costPerKg == null ? undefined : Number(batch.costPerKg),
                    lines: batchRecipeLines.rows
                        .filter((line) => line.batchKey === batch.id)
                        .map((line) => ({
                            id: `${batch.id}-${line.lineIndex}`,
                            source: line.sourceType,
                            refId: line.sourceType === 'recipe' ? line.componentRecipeCode : line.itemCode,
                            qty: Number(line.quantity),
                            unitId: line.unitCode,
                        })),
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
            menu: menus.rows.map((menu) => ({
                ...menu,
                portionQty: Number(menu.portionQty),
                sellingPrice: Number(menu.sellingPrice),
                priceHistory: menuPriceHistory.rows
                    .filter((entry) => entry.menuCode === menu.code)
                    .map((entry) => ({
                        id: String(entry.id),
                        price: Number(entry.price),
                        changedAt: entry.changedAt,
                    })),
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

        const itemCode = c.itemId ? String(c.itemId).trim() : null;
        if (itemCode) {
            const itemExists = await pool.query('SELECT 1 FROM item_master WHERE item_code=$1', [itemCode]);
            if (itemExists.rows.length === 0) throw new Error('Selected item was not found');
        }

        const duplicate = await pool.query(`
            SELECT conversion_key AS id
            FROM unit_conversion
            WHERE from_unit_code=$1
              AND to_unit_code=$2
              AND item_code IS NOT DISTINCT FROM $3
            LIMIT 1
        `, [fromUnit, toUnit, itemCode]);
        if (duplicate.rows.length > 0) {
            throw new Error(`Duplicate unit conversion: ${fromUnit} → ${toUnit} already exists${itemCode ? ` for item ${itemCode}` : ' globally'}.`);
        }

        const key = `C-${fromUnit}-${toUnit}-${c.itemId || 'GLOBAL'}`
            .replace(/[^A-Z0-9_-]/gi, '-')
            .slice(0, 50);
        const result = await pool.query(`
            INSERT INTO unit_conversion (
                conversion_key, from_unit_code, to_unit_code, factor, item_code, notes
            ) VALUES ($1,$2,$3,$4,$5,$6)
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
    await pool.query(`ALTER TABLE units ADD COLUMN IF NOT EXISTS kind VARCHAR(20)`);
    await pool.query(`
        UPDATE units SET kind = CASE
            WHEN UPPER(code) IN ('KG', 'G') THEN 'weight'
            WHEN UPPER(code) IN ('LTR', 'L', 'ML') THEN 'volume'
            ELSE 'count'
        END
        WHERE kind IS NULL
    `);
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
        ALTER TABLE batch_preparation
        ADD COLUMN IF NOT EXISTS yield_unit_code VARCHAR(20)
    `);
    await pool.query(`
        ALTER TABLE batch_preparation
        ALTER COLUMN prep_date TYPE TIMESTAMP WITHOUT TIME ZONE
        USING prep_date::timestamp
    `);
    await pool.query(`
        ALTER TABLE batch_preparation
        ADD COLUMN IF NOT EXISTS batch_cost NUMERIC(18,4)
    `);
    await pool.query(`
        ALTER TABLE batch_preparation
        ADD COLUMN IF NOT EXISTS cost_per_kg NUMERIC(18,4)
    `);
    await pool.query(`
        UPDATE batch_preparation bp
        SET yield_unit_code = COALESCE(r.yield_unit_code, 'KG')
        FROM recipe r
        WHERE r.recipe_code = bp.recipe_code
          AND bp.yield_unit_code IS NULL
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS batch_recipe_lines (
            batch_preparation_key VARCHAR(50) NOT NULL REFERENCES batch_preparation(batch_preparation_key) ON DELETE CASCADE,
            line_index INTEGER NOT NULL,
            source_type VARCHAR(20) NOT NULL CHECK (source_type IN ('item', 'recipe')),
            item_code VARCHAR(50) REFERENCES item_master(item_code),
            component_recipe_code VARCHAR(50) REFERENCES recipe(recipe_code),
            quantity NUMERIC(18,3) NOT NULL CHECK (quantity > 0),
            unit_code VARCHAR(20) NOT NULL REFERENCES units(code),
            PRIMARY KEY (batch_preparation_key, line_index),
            CHECK (
                (source_type = 'item' AND item_code IS NOT NULL AND component_recipe_code IS NULL)
                OR
                (source_type = 'recipe' AND item_code IS NULL AND component_recipe_code IS NOT NULL)
            )
        )
    `);
    await pool.query(`
        INSERT INTO batch_recipe_lines (
            batch_preparation_key, line_index, source_type, item_code,
            component_recipe_code, quantity, unit_code
        )
        SELECT source.batch_key, source.line_index, source.source_type,
               source.item_code, source.component_recipe_code,
               source.quantity, source.unit_code
        FROM (
            SELECT bp.batch_preparation_key AS batch_key,
                   ROW_NUMBER() OVER (PARTITION BY bp.batch_preparation_key ORDER BY bpi.item_code)::INTEGER - 1 AS line_index,
                   'item'::VARCHAR AS source_type, bpi.item_code,
                   NULL::VARCHAR AS component_recipe_code,
                   bpi.quantity, bpi.unit_code
            FROM batch_preparation bp
            JOIN batch_preparation_items bpi USING (batch_preparation_key)
            UNION ALL
            SELECT bp.batch_preparation_key AS batch_key,
                   ROW_NUMBER() OVER (PARTITION BY bp.batch_preparation_key ORDER BY rl.line_index)::INTEGER - 1 AS line_index,
                   rl.source_type, rl.item_code, rl.component_recipe_code,
                   rl.quantity, rl.unit_code
            FROM batch_preparation bp
            JOIN recipe_lines rl ON rl.recipe_code = bp.recipe_code
            WHERE NOT EXISTS (
                SELECT 1 FROM batch_preparation_items bpi
                WHERE bpi.batch_preparation_key = bp.batch_preparation_key
            )
        ) source
        ON CONFLICT (batch_preparation_key, line_index) DO NOTHING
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
        CREATE TABLE IF NOT EXISTS menu_master (
            menu_code VARCHAR(50) PRIMARY KEY,
            menu_name VARCHAR(150) NOT NULL,
            recipe_code VARCHAR(50) UNIQUE REFERENCES recipe(recipe_code) ON DELETE SET NULL,
            portion_qty NUMERIC(18,3) NOT NULL DEFAULT 1 CHECK (portion_qty > 0),
            portion_unit_code VARCHAR(20) NOT NULL REFERENCES units(code),
            selling_price NUMERIC(18,2) NOT NULL DEFAULT 0 CHECK (selling_price >= 0),
            is_active BOOLEAN NOT NULL DEFAULT TRUE
        )
    `);
    await pool.query(`
        ALTER TABLE menu_master
        DROP CONSTRAINT IF EXISTS menu_master_menu_code_fkey
    `);
    await pool.query(`
        ALTER TABLE menu_master
        DROP CONSTRAINT IF EXISTS menu_code_matches_recipe
    `);
    await pool.query(`
        ALTER TABLE menu_master
        DROP CONSTRAINT IF EXISTS menu_master_recipe_code_fkey
    `);
    await pool.query(`
        ALTER TABLE menu_master
        ADD CONSTRAINT menu_master_recipe_code_fkey
        FOREIGN KEY (recipe_code) REFERENCES recipe(recipe_code) ON DELETE SET NULL
    `);
    await pool.query(`
        ALTER TABLE menu_master
        ALTER COLUMN recipe_code DROP NOT NULL
    `);
    await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_menu_master_name_ci
        ON menu_master (LOWER(TRIM(menu_name)))
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS menu_price_history (
            id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            menu_code VARCHAR(50) NOT NULL REFERENCES menu_master(menu_code) ON DELETE CASCADE,
            price NUMERIC(18,2) NOT NULL CHECK (price >= 0),
            changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
    await pool.query(`
        INSERT INTO menu_master (
            menu_code, menu_name, recipe_code, portion_qty,
            portion_unit_code, selling_price, is_active
        )
        SELECT recipe_code, recipe_name, recipe_code, 1,
               CASE WHEN EXISTS (
                   SELECT 1 FROM units WHERE code = recipe.yield_unit_code
               ) THEN recipe.yield_unit_code ELSE 'PCS' END,
               0, is_active
        FROM recipe
        WHERE is_menuitem = TRUE
        ON CONFLICT (menu_code) DO NOTHING
    `);
    await pool.query(`
        ALTER TABLE unit_conversion
        ADD COLUMN IF NOT EXISTS item_code VARCHAR(50)
        REFERENCES item_master(item_code)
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

export { app, ensureRecipeSchema };

if (!process.env.VERCEL) {
    ensureRecipeSchema()
        .then(() => app.listen(port, () => {
            console.log(`Recipe API listening on http://localhost:${port}`);
        }))
        .catch((error) => {
            console.error('Failed to initialize recipe schema:', error);
            process.exit(1);
        });
}
