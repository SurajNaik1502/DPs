import { useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { Modal } from "../components/Modal";
import { latestPurchaseRate } from "../lib/costing";
import { fmtMoney, unitCode } from "../lib/units";
import {
  deleteItemFromDb,
  importItemsToDb,
  saveItemToDb,
  useStore,
} from "../store/db";
import type { Item, ItemKind, Recipe } from "../types";

type ItemSortColumn = "code" | "item" | "category" | "baseUnit" | "latestPrice";

const empty = (): Item => ({
  id: "",
  code: "",
  name: "",
  kind: "raw",
  category: "Spices",
  baseUnitId: "u-kg",
  purchaseUnitId: "u-kg",
  minStock: 1,
  active: true,
});

export function Items() {
  const { state, user, refreshFromDb } = useStore();
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState({
    code: "",
    item: "",
    category: "",
    baseUnit: "",
    minPrice: "",
    maxPrice: "",
  });
  const [sortColumn, setSortColumn] = useState<ItemSortColumn>("code");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("asc");
  const [edit, setEdit] = useState<Item | null>(null);
  const [saving, setSaving] = useState(false);
  const [importModal, setImportModal] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [pendingItems, setPendingItems] = useState<
    Array<{
      itemCode: string;
      itemDesc: string;
      category: string;
      baseUnit: string;
      isActive: boolean;
    }>
  >([]);
  const rows = useMemo(() => {
    const minPrice =
      filters.minPrice === "" ? null : Number(filters.minPrice);
    const maxPrice =
      filters.maxPrice === "" ? null : Number(filters.maxPrice);
    const globalQuery = q.toLowerCase();
    const latestPrices = new Map(
      state.items.map((item) => [
        item.id,
        latestPurchaseRate(state, item.id) ?? 0,
      ]),
    );

    return [...state.items]
      .filter((item) => {
        const latestPrice = latestPrices.get(item.id) ?? 0;
        const globalMatch =
          !globalQuery ||
          `${item.name} ${item.code} ${item.category}`
            .toLowerCase()
            .includes(globalQuery);

        return (
          globalMatch &&
          item.code.toLowerCase().includes(filters.code.toLowerCase()) &&
          `${item.name} ${item.kind}`
            .toLowerCase()
            .includes(filters.item.toLowerCase()) &&
          item.category
            .toLowerCase()
            .includes(filters.category.toLowerCase()) &&
          (!filters.baseUnit || item.baseUnitId === filters.baseUnit) &&
          (minPrice === null ||
            !Number.isFinite(minPrice) ||
            latestPrice >= minPrice) &&
          (maxPrice === null ||
            !Number.isFinite(maxPrice) ||
            latestPrice <= maxPrice)
        );
      })
      .sort((left, right) => {
        let comparison = 0;
        if (sortColumn === "code") {
          comparison = left.code.localeCompare(right.code, undefined, {
            numeric: true,
            sensitivity: "base",
          });
        } else if (sortColumn === "item") {
          comparison =
            left.name.localeCompare(right.name, undefined, {
              sensitivity: "base",
            }) || left.kind.localeCompare(right.kind);
        } else if (sortColumn === "category") {
          comparison = left.category.localeCompare(right.category, undefined, {
            sensitivity: "base",
          });
        } else if (sortColumn === "baseUnit") {
          comparison = unitCode(state, left.baseUnitId).localeCompare(
            unitCode(state, right.baseUnitId),
            undefined,
            { numeric: true, sensitivity: "base" },
          );
        } else {
          comparison =
            (latestPrices.get(left.id) ?? 0) -
            (latestPrices.get(right.id) ?? 0);
        }

        if (comparison === 0) {
          comparison = left.code.localeCompare(right.code, undefined, {
            numeric: true,
            sensitivity: "base",
          });
        }
        return sortDirection === "asc" ? comparison : -comparison;
      });
  }, [state, q, filters, sortColumn, sortDirection]);

  const updateFilter = (key: keyof typeof filters, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
  };

  const sortBy = (column: ItemSortColumn) => {
    if (sortColumn === column) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSortColumn(column);
    setSortDirection("asc");
  };

  const sortHeader = (column: ItemSortColumn, label: string) => {
    const selected = sortColumn === column;
    return (
      <th
        className={column === "latestPrice" ? "num" : undefined}
        aria-sort={
          selected
            ? sortDirection === "asc"
              ? "ascending"
              : "descending"
            : "none"
        }
      >
        <button
          type="button"
          className="item-sort-button"
          onClick={() => sortBy(column)}
        >
          {label}
          <span aria-hidden="true">
            {selected ? (sortDirection === "asc" ? "↑" : "↓") : "↕"}
          </span>
        </button>
      </th>
    );
  };

  const persist = async (item: Item) => {
    try {
      setSaving(true);

      const itemName = item.name.trim();
      if (!itemName) {
        alert("Item name is required.");
        return;
      }

      if (!item.id) {
        const duplicate = state.items.find(
          (existing) =>
            existing.name.trim().toLowerCase() === itemName.toLowerCase(),
        );
        if (duplicate) {
          alert(
            `Duplicate item name: "${duplicate.name}" already exists (${duplicate.code}).`,
          );
          return;
        }
      }

      const payload = {
        ...item,
        id: item.id || undefined,
        name: itemName,
        code: item.id ? item.code : item.code.trim(),
        minStock: Number(item.minStock ?? 0),
      };

      await saveItemToDb(payload);
      await refreshFromDb();
      setEdit(null);
    } catch (error) {
      console.error(error);
      alert(error instanceof Error ? error.message : "Failed to save item");
    } finally {
      setSaving(false);
    }
  };

  const downloadItemTemplate = () => {
    const workbook = XLSX.utils.book_new();
    const template = XLSX.utils.aoa_to_sheet([["Item Description"]]);
    template["!cols"] = [{ wch: 36 }];

    const units = XLSX.utils.aoa_to_sheet([
      ["Unit Code", "Unit Name"],
      ...state.units.map((unit) => [unit.code, unit.name]),
    ]);
    units["!cols"] = [{ wch: 14 }, { wch: 24 }];

    XLSX.utils.book_append_sheet(workbook, template, "Item Template");
    XLSX.utils.book_append_sheet(workbook, units, "Units Reference");
    XLSX.writeFile(workbook, "item-master-import-template.xlsx");
  };

  const exportItemsExcel = () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      [
        "ID",
        "Code",
        "Name",
        "Kind",
        "Category",
        "Base Unit",
        "Purchase Unit",
        "Minimum Stock",
        "Active",
        "Latest Purchase Rate",
      ],
      ...state.items.map((item) => [
        item.id,
        item.code,
        item.name,
        item.kind,
        item.category,
        unitCode(state, item.baseUnitId),
        unitCode(state, item.purchaseUnitId),
        item.minStock,
        item.active,
        latestPurchaseRate(state, item.id) ?? "",
      ]),
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Items");
    XLSX.writeFile(workbook, "item-master-export.xlsx");
  };

  const uploadItemsExcel = (file: File) => {
    setImporting(true);
    setImportStatus("");

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const bytes = new Uint8Array(event.target?.result as ArrayBuffer);
        const workbook = XLSX.read(bytes, { type: "array" });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        if (!sheet) throw new Error("The Excel file has no worksheets");

        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
          defval: "",
        });
        if (rows.length === 0) throw new Error("The Excel worksheet is empty");

        const normalizedKey = (value: unknown) =>
          String(value ?? "")
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "");

        const getValue = (row: Record<string, unknown>, names: string[]) => {
          const wanted = names.map(normalizedKey);
          const entry = Object.entries(row).find(([key]) =>
            wanted.includes(normalizedKey(key)),
          );
          return entry?.[1] ?? "";
        };

        const parsed: typeof pendingItems = [];
        const errors: string[] = [];

        rows.forEach((row, index) => {
          const itemDesc = String(
            getValue(row, ["Item Description", "Item Desc", "Name", "Item"]),
          ).trim();

          if (!itemDesc) {
            errors.push(`Row ${index + 2}: Item Description is required`);
            return;
          }

          const normalizedDesc = itemDesc.toLowerCase();
          const existing = state.items.find(
            (item) => item.name.trim().toLowerCase() === normalizedDesc,
          );

          parsed.push({
            itemCode: existing?.code ?? "To be generated",
            itemDesc,
            category: existing?.category ?? inferItemCategory(itemDesc),
            baseUnit: existing?.baseUnitId ?? "KG",
            isActive: existing?.active ?? true,
          });
        });

        if (errors.length > 0) throw new Error(errors.slice(0, 5).join(" • "));
        setPendingItems(parsed);
        setImportStatus(
          `Parsed ${parsed.length} item row(s). Review below, then save.`,
        );
      } catch (error) {
        setImportStatus(
          error instanceof Error
            ? error.message
            : "Failed to import Excel file",
        );
      } finally {
        setImporting(false);
      }
    };

    reader.onerror = () => {
      setImporting(false);
      setImportStatus("Could not read the selected Excel file");
    };
    reader.readAsArrayBuffer(file);
  };

  const saveImportedItems = async () => {
    if (pendingItems.length === 0) {
      setImportStatus("Choose an Excel file and review its rows first");
      return;
    }

    try {
      setImporting(true);
      setImportStatus("");

      const payload = pendingItems.map((item) => ({
        itemCode: item.itemCode === "To be generated" ? "" : item.itemCode,
        itemDesc: item.itemDesc,
        category: item.category,
        baseUnit: "KG",
        isActive: true,
      }));

      const result = await importItemsToDb(payload);
      await refreshFromDb();
      setPendingItems([]);
      setImportStatus(`Imported ${result.imported} item row(s) successfully`);
    } catch (error) {
      setImportStatus(
        error instanceof Error ? error.message : "Failed to import items",
      );
    } finally {
      setImporting(false);
    }
  };

  const inferItemCategory = (description: string) => {
    const text = description.toLowerCase();

    if (/oil|ghee|butter|dalda/.test(text)) return "Oils & Fats";
    if (/milk|cheese|paneer|cream|amul|dairy/.test(text))
      return "Dairy & Milk Products";
    if (/rice|rava|poha|sabudana|wheat|grain|flour/.test(text))
      return "Grains & Cereals";
    if (/dal|matki|channa|peas|vatana|bean|urad|chawali|seng/.test(text))
      return "Pulses & Legumes";
    if (
      /onion|potato|tomato|carrot|capsicum|capiscum|brocoli|vegetable|brinjal|cabbage|mushroom|spinach|beans|cauliflower|lemon|ginger|garlic/.test(
        text,
      )
    )
      return "Vegetables";
    if (
      /chilly|chilli|mirchi|pepper|masala|chutney powder|powder|jeera|rai|haldi|turmeric|hing|hing|elachi|lavang|spice|garam|curry powder/.test(
        text,
      )
    )
      return "Spices & Masalas";
    if (/sauce|paste|kikoman|ketchup|seasoning|soya/.test(text))
      return "Sauces & Condiments";
    if (
      /basil|mint|coriander|leaf|leaves|kadipatta|curry|thyme|celery|lemongrass/.test(
        text,
      )
    )
      return "Herbs & Leaves";
    if (/sugar|jaggery|gur|sweet/.test(text)) return "Sweeteners";
    if (/water|milk/.test(text)) return "Beverages & Utilities";
    if (/batter|prepared|soup|mix/.test(text)) return "Prepared Bases";
    if (/salt/.test(text)) return "Seasonings";
    if (/fruit|apple|banana|mango|coconut|lemon/.test(text))
      return "Fruits & Fresh Produce";

    return "General";
  };

  const confirmDelete = (item: Item) => {
    const recipeReferences = state.recipes.filter((recipe) => {
      const usesItem = (lines: Recipe["lines"] | undefined) =>
        lines?.some(
          (line) => line.source === "item" && line.refId === item.id,
        ) ?? false;
      return (
        usesItem(recipe.lines) ||
        (recipe.batches?.some((batch) => usesItem(batch.lines)) ?? false)
      );
    });

    if (recipeReferences.length > 0) {
      const recipeList = recipeReferences
        .map(
          (recipe) =>
            `- ${recipe.kind === "menu" ? "Menu recipe" : "Component recipe"}: ${recipe.name} (${recipe.code})`,
        )
        .join("\n");
      window.alert(
        `Cannot delete "${item.name}" (${item.code}). It is used by:\n${recipeList}`,
      );
      return;
    }

    const confirmed = window.confirm(
      `Are you sure you want to delete the item "${item.name}" (${item.code})? This action cannot be undone.`,
    );
    if (confirmed) deleteItem(item);
  };

  const deleteItem = async (item: Item) => {
    try {
      setSaving(true);
      await deleteItemFromDb(item.code);
      await refreshFromDb();
    } catch (error) {
      alert(error instanceof Error ? error.message : "Failed to delete item");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Item master</h2>
          <p className="muted">
            Raw materials at item level. Latest purchase rates are used for
            costing.
          </p>
        </div>
        <div className="item-page-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={exportItemsExcel}
          >
            Export Excel
          </button>
          {user?.role !== "kitchen" && (
            <>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setPendingItems([]);
                  setImportStatus("");
                  setImportModal(true);
                }}
              >
                Import Excel
              </button>
              <button className="btn" onClick={() => setEdit(empty())}>
                New item
              </button>
            </>
          )}
        </div>
      </div>
      <div className="card">
        <div className="toolbar">
          <input
            placeholder="Search code, name, category"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {user?.role !== "kitchen" && (
            <button
              className="btn"
              onClick={() => setImportModal(true)}
              disabled={importing}
            >
              {importing ? "Importing..." : "Import items"}
            </button>
          )}
        </div>
        <table>
          <thead>
            <tr>
              {sortHeader("code", "Code")}
              {sortHeader("item", "Item")}
              {sortHeader("category", "Category")}
              {sortHeader("baseUnit", "Base")}
              {sortHeader("latestPrice", "Latest price")}
              <th></th>
            </tr>
            <tr className="item-filter-row">
              <th>
                <input
                  aria-label="Filter by item code"
                  placeholder="Filter code"
                  value={filters.code}
                  onChange={(event) =>
                    updateFilter("code", event.target.value)
                  }
                />
              </th>
              <th>
                <input
                  aria-label="Filter by item name or kind"
                  placeholder="Filter item"
                  value={filters.item}
                  onChange={(event) =>
                    updateFilter("item", event.target.value)
                  }
                />
              </th>
              <th>
                <input
                  aria-label="Filter by category"
                  placeholder="Filter category"
                  value={filters.category}
                  onChange={(event) =>
                    updateFilter("category", event.target.value)
                  }
                />
              </th>
              <th>
                <select
                  aria-label="Filter by base unit"
                  value={filters.baseUnit}
                  onChange={(event) =>
                    updateFilter("baseUnit", event.target.value)
                  }
                >
                  <option value="">All units</option>
                  {state.units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.code}
                    </option>
                  ))}
                </select>
              </th>
              <th>
                <div className="item-price-filter">
                  <input
                    type="number"
                    min={0}
                    step="any"
                    aria-label="Minimum latest price"
                    placeholder="Min"
                    value={filters.minPrice}
                    onChange={(event) =>
                      updateFilter("minPrice", event.target.value)
                    }
                  />
                  <input
                    type="number"
                    min={0}
                    step="any"
                    aria-label="Maximum latest price"
                    placeholder="Max"
                    value={filters.maxPrice}
                    onChange={(event) =>
                      updateFilter("maxPrice", event.target.value)
                    }
                  />
                </div>
              </th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.id}>
                <td>{item.code}</td>
                <td>
                  {item.name}
                  <div className="muted">{item.kind}</div>
                </td>
                <td>
                  <span className="tag">{item.category}</span>
                </td>
                <td>{unitCode(state, item.baseUnitId)}</td>
                <td className="num">
                  {fmtMoney(latestPurchaseRate(state, item.id) ?? 0)}
                </td>
                <td>
                  <div className="row-actions">
                    <button
                      className="btn ghost small"
                      onClick={() => setEdit(item)}
                    >
                      Edit
                    </button>
                    {user?.role !== "kitchen" && (
                      <button
                        className="icon-btn"
                        type="button"
                        title={`Delete ${item.name}`}
                        aria-label={`Delete ${item.name}`}
                        onClick={() => confirmDelete(item)}
                        disabled={saving}
                      >
                        🗑
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal
          title={edit.id ? "Edit item" : "New item"}
          onClose={() => setEdit(null)}
        >
          <div className="form-grid">
            <div>
              <label>Code</label>
              <input
                value={edit.code}
                onChange={(e) => setEdit({ ...edit, code: e.target.value })}
              />
            </div>
            <div>
              <label>Name</label>
              <input
                value={edit.name}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
              />
            </div>
            <div>
              <label>Kind</label>
              <select
                value={edit.kind}
                onChange={(e) =>
                  setEdit({ ...edit, kind: e.target.value as ItemKind })
                }
              >
                <option value="raw">Raw</option>
                <option value="packaging">Packaging</option>
                <option value="consumable">Consumable</option>
              </select>
            </div>
            <div>
              <label>Category</label>
              <input
                value={edit.category}
                onChange={(e) => setEdit({ ...edit, category: e.target.value })}
              />
            </div>
            <div>
              <label>Base unit</label>
              <select
                value={edit.baseUnitId}
                onChange={(e) =>
                  setEdit({ ...edit, baseUnitId: e.target.value })
                }
              >
                {state.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code} — {u.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label>Purchase unit</label>
              <select
                value={edit.purchaseUnitId}
                onChange={(e) =>
                  setEdit({ ...edit, purchaseUnitId: e.target.value })
                }
              >
                {state.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button
              className="btn"
              onClick={() => persist(edit)}
              disabled={saving}
            >
              {saving ? "Saving..." : "Save item"}
            </button>
          </div>
        </Modal>
      )}
      {importModal && (
        <Modal
          title="Import items — review before saving"
          onClose={() => {
            setImportModal(false);
            setPendingItems([]);
            setImportStatus("");
          }}
        >
          <div className="item-import-actions">
            <div>
              <strong>Excel Item Master format</strong>
              <p className="muted">
                Excel column: Item Description. Item Code is generated
                automatically; Base Unit defaults to KG and Active defaults to
                Yes.
              </p>
            </div>
            <div className="excel-upload-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={downloadItemTemplate}
              >
                Download template
              </button>
              <label className="btn file-upload">
                {importing ? "Reading..." : "Choose Excel file"}
                <input
                  type="file"
                  accept=".xlsx,.xls"
                  disabled={importing}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) uploadItemsExcel(file);
                  }}
                />
              </label>
            </div>
          </div>

          {importStatus && <p className="upload-status">{importStatus}</p>}

          {pendingItems.length > 0 && (
            <div className="purchase-grid-wrap item-review-wrap">
              <div className="purchase-grid-actions">
                <strong>Item review grid</strong>
                <span className="muted">{pendingItems.length} row(s)</span>
              </div>
              <table className="purchase-grid item-review-grid">
                <thead>
                  <tr>
                    <th>Item Code</th>
                    <th>Item Description</th>
                    <th>Category</th>
                    <th>Base Unit</th>
                    <th>Active</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingItems.map((item, index) => (
                    <tr key={`${item.itemCode}-${index}`}>
                      <td>{item.itemCode}</td>
                      <td>{item.itemDesc}</td>
                      <td>{item.category}</td>
                      <td>{item.baseUnit}</td>
                      <td>{item.isActive ? "Yes" : "No"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="modal-actions">
            <button
              className="btn ghost"
              onClick={() => {
                setImportModal(false);
                setPendingItems([]);
                setImportStatus("");
              }}
            >
              Cancel
            </button>
            <button
              className="btn"
              onClick={saveImportedItems}
              disabled={importing || pendingItems.length === 0}
            >
              {importing ? "Importing..." : "Save items"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
