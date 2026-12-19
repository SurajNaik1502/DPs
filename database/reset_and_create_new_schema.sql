-- Replacement schema: reset and recreate all recipe application data.
BEGIN;

DROP TABLE IF EXISTS
    menu_price_history,
    menu_items,
    recipe_lines,
    recipe_batches,
    recipes,
    batch_preparation_items,
    batch_preparation,
    purchases,
    conversions,
    items,
    units,
    users,
    recipe,
    item_master,
    purchase,
    batch_preparation_items,
    batch_preparation,
    item_master_table,
    purchase_table,
    recipe_table
CASCADE;

CREATE TABLE users (
    id VARCHAR(50) PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    username VARCHAR(80) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'kitchen', 'purchase'))
);

CREATE TABLE units (
    code VARCHAR(20) PRIMARY KEY,
    name VARCHAR(80) NOT NULL,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('weight', 'volume', 'count')),
    is_base BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE item_master (
    item_code VARCHAR(50) PRIMARY KEY,
    item_desc VARCHAR(200) NOT NULL,
    category VARCHAR(100) NOT NULL,
    base_unit VARCHAR(20) NOT NULL REFERENCES units(code),
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

DROP SEQUENCE IF EXISTS purchase_id_seq CASCADE;

CREATE SEQUENCE purchase_id_seq START WITH 1;

CREATE TABLE purchase (
    purchase_id VARCHAR(50) PRIMARY KEY DEFAULT ('PUR-' || LPAD(nextval('purchase_id_seq')::TEXT, 6, '0')),
    purchase_date DATE NOT NULL,
    item_code VARCHAR(50) NOT NULL REFERENCES item_master(item_code),
    quantity NUMERIC(18,3) NOT NULL CHECK (quantity > 0),
    unit_code VARCHAR(20) NOT NULL REFERENCES units(code),
    rate NUMERIC(18,3) NOT NULL CHECK (rate >= 0)
);

CREATE TABLE recipe (
    recipe_code VARCHAR(50) PRIMARY KEY,
    recipe_name VARCHAR(150) NOT NULL,
    is_subrecipe BOOLEAN NOT NULL DEFAULT FALSE,
    is_menuitem BOOLEAN NOT NULL DEFAULT FALSE,
    remarks TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE batch_preparation (
    batch_preparation_key VARCHAR(50) PRIMARY KEY,
    recipe_code VARCHAR(50) NOT NULL REFERENCES recipe(recipe_code),
    prep_date DATE NOT NULL,
    total_quantity_prepared NUMERIC(18,3) NOT NULL CHECK (total_quantity_prepared > 0)
);

CREATE TABLE batch_preparation_items (
    batch_preparation_key VARCHAR(50) NOT NULL REFERENCES batch_preparation(batch_preparation_key) ON DELETE CASCADE,
    item_code VARCHAR(50) NOT NULL REFERENCES item_master(item_code),
    quantity NUMERIC(18,3) NOT NULL CHECK (quantity > 0),
    unit_code VARCHAR(20) NOT NULL REFERENCES units(code),
    PRIMARY KEY (batch_preparation_key, item_code)
);

CREATE INDEX idx_item_master_category ON item_master(category);
CREATE INDEX idx_item_master_active ON item_master(is_active);
CREATE INDEX idx_purchase_date ON purchase(purchase_date);
CREATE INDEX idx_purchase_item ON purchase(item_code);
CREATE INDEX idx_recipe_active ON recipe(is_active);
CREATE INDEX idx_batch_recipe ON batch_preparation(recipe_code);
CREATE INDEX idx_batch_prep_items_item ON batch_preparation_items(item_code);

INSERT INTO users (id, name, username, password, role) VALUES
    ('usr-admin', 'Rajesh Naik', 'admin', 'admin123', 'admin'),
    ('usr-kitchen', 'Chef Ramesh', 'kitchen', 'kitchen123', 'kitchen'),
    ('usr-purchase', 'Priya Stores', 'purchase', 'purchase123', 'purchase');

INSERT INTO units (code, name, kind, is_base) VALUES
    ('KG', 'Kilogram', 'weight', TRUE),
    ('G', 'Gram', 'weight', FALSE),
    ('LTR', 'Litre', 'volume', TRUE),
    ('ML', 'Millilitre', 'volume', FALSE),
    ('PCS', 'Pieces', 'count', TRUE),
    ('BNCH', 'Bunch', 'count', FALSE),
    ('PLT', 'Plate', 'count', TRUE);

COMMIT;
