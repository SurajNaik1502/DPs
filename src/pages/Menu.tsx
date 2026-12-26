import { Fragment, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { Modal } from "../components/Modal";
import { fmtMoney } from "../lib/units";
import {
  deleteMenuFromDb,
  importMenusToDb,
  saveMenuToDb,
  useStore,
} from "../store/db";
import type { MenuItem } from "../types";

type MenuImportRow = {
  name: string;
  portionQty: number;
  portionUnitId: string;
  sellingPrice: number;
};

const empty = (): MenuItem => ({
  id: "",
  code: "",
  name: "",
  recipeId: "",
  portionQty: 1,
  portionUnitId: "u-plate",
  sellingPrice: 0,
  active: true,
  priceHistory: [],
});

export function Menu() {
  const { state, refreshFromDb, user } = useStore();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<MenuItem | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingMenus, setPendingMenus] = useState<MenuImportRow[]>([]);
  const [menuImportStatus, setMenuImportStatus] = useState("");
  const [menuImporting, setMenuImporting] = useState(false);
  const selected = state.menu.find((menu) => menu.id === selectedId) ?? null;

  const rows = useMemo(
    () =>
      state.menu.filter(
        (m) =>
          m.name.toLowerCase().includes(q.toLowerCase()) ||
          m.code.toLowerCase().includes(q.toLowerCase()),
      ),
    [state.menu, q],
  );

  const persist = async (menu: MenuItem) => {
    const name = menu.name.trim();
    if (!name) {
      window.alert("Menu name is required.");
      return;
    }

    const duplicateName = state.menu.find(
      (candidate) =>
        candidate.id !== menu.id &&
        candidate.name.trim().toLowerCase() === name.toLowerCase(),
    );
    if (duplicateName) {
      window.alert(`A menu item named "${name}" already exists.`);
      return;
    }

    try {
      await saveMenuToDb({
        ...menu,
        name,
        code: menu.id ? menu.code : "",
        recipeId: "",
      });
      await refreshFromDb();
      setEdit(null);
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Failed to save menu item",
      );
    }
  };

  const handleDelete = async (code: string) => {
    if (!window.confirm("Delete this menu?")) return;
    try {
      await deleteMenuFromDb(code);
      if (selectedId === code) setSelectedId(null);
      await refreshFromDb();
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Failed to delete menu item",
      );
    }
  };

  const applyPrice = async (menu: MenuItem, price: number) => {
    if (!Number.isFinite(price) || price < 0) {
      window.alert("Selling price must be zero or greater.");
      return;
    }
    try {
      await saveMenuToDb({ ...menu, sellingPrice: price });
      await refreshFromDb();
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Failed to update price",
      );
    }
  };

  const downloadMenuTemplate = () => {
    const workbook = XLSX.utils.book_new();
    const menuSheet = XLSX.utils.aoa_to_sheet([
      ["Menu name", "Portion qty", "Portion unit", "Selling price"],
    ]);
    menuSheet["!cols"] = [
      { wch: 32 },
      { wch: 14 },
      { wch: 18 },
      { wch: 16 },
    ];
    const unitSheet = XLSX.utils.aoa_to_sheet([
      ["Unit Code", "Unit Name"],
      ...state.units.map((unit) => [unit.code, unit.name]),
    ]);
    unitSheet["!cols"] = [{ wch: 16 }, { wch: 24 }];

    XLSX.utils.book_append_sheet(workbook, menuSheet, "Menu Master");
    XLSX.utils.book_append_sheet(workbook, unitSheet, "Portion Units");
    XLSX.writeFile(workbook, "menu-master-import-template.xlsx");
  };

  const exportMenuMasterExcel = () => {
    const menuSheet = XLSX.utils.aoa_to_sheet([
      [
        "ID",
        "Code",
        "Name",
        "Portion Quantity",
        "Portion Unit",
        "Selling Price",
        "Active",
        "Recipe Code",
        "Recipe Name",
      ],
      ...state.menu.map((menu) => {
        const unit = state.units.find(
          (candidate) => candidate.id === menu.portionUnitId,
        );
        const recipe = state.recipes.find(
          (candidate) => candidate.id === menu.recipeId,
        );
        return [
          menu.id,
          menu.code,
          menu.name,
          menu.portionQty,
          unit?.code ?? menu.portionUnitId,
          menu.sellingPrice,
          menu.active,
          recipe?.code ?? menu.recipeId,
          recipe?.name ?? "",
        ];
      }),
    ]);
    const priceHistorySheet = XLSX.utils.aoa_to_sheet([
      ["Menu Code", "Menu Name", "History ID", "Price", "Changed At"],
      ...state.menu.flatMap((menu) =>
        (menu.priceHistory ?? []).map((entry) => [
          menu.code,
          menu.name,
          entry.id,
          entry.price,
          entry.changedAt,
        ]),
      ),
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, menuSheet, "Menu Master");
    XLSX.utils.book_append_sheet(
      workbook,
      priceHistorySheet,
      "Price History",
    );
    XLSX.writeFile(workbook, "menu-master-export.xlsx");
  };

  const uploadMenuExcel = (file: File) => {
    setMenuImporting(true);
    setPendingMenus([]);
    setMenuImportStatus("");

    const reader = new FileReader();
    reader.onload = (event) => {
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
        const parsed: MenuImportRow[] = [];
        const errors: string[] = [];
        const seenNames = new Set(
          state.menu.map((menu) => menu.name.trim().toLowerCase()),
        );

        rows.forEach((row, index) => {
          const rowNumber = index + 2;
          const name = String(getValue(row, ["Menu name"])).trim();
          const portionQty = Number(getValue(row, ["Portion qty"]));
          const rawPrice = getValue(row, ["Selling price"]);
          const sellingPrice =
            String(rawPrice).trim() === "" ? 0 : Number(rawPrice);
          const unitValue = String(getValue(row, ["Portion unit"])).trim();
          const unitKey = normalizedKey(unitValue);
          const unit = state.units.find(
            (candidate) =>
              normalizedKey(candidate.code) === unitKey ||
              normalizedKey(candidate.name) === unitKey ||
              normalizedKey(candidate.id) === unitKey,
          );
          let valid = true;

          if (!name) {
            errors.push(`Row ${rowNumber}: Menu name is required`);
            valid = false;
          } else if (seenNames.has(name.toLowerCase())) {
            errors.push(`Row ${rowNumber}: Menu name "${name}" already exists or is duplicated`);
            valid = false;
          } else {
            seenNames.add(name.toLowerCase());
          }
          if (!Number.isFinite(portionQty) || !(portionQty > 0)) {
            errors.push(`Row ${rowNumber}: Portion qty must be greater than zero`);
            valid = false;
          }
          if (!unit) {
            errors.push(`Row ${rowNumber}: Unknown portion unit "${unitValue}"`);
            valid = false;
          }
          if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
            errors.push(`Row ${rowNumber}: Selling price must be zero or greater`);
            valid = false;
          }

          if (valid && unit) {
            parsed.push({
              name,
              portionQty,
              portionUnitId: unit.id,
              sellingPrice,
            });
          }
        });

        if (errors.length > 0) throw new Error(errors.slice(0, 5).join(" • "));
        setPendingMenus(parsed);
        setMenuImportStatus(
          `Parsed ${parsed.length} menu row(s). Review below, then import.`,
        );
      } catch (error) {
        setMenuImportStatus(
          error instanceof Error ? error.message : "Failed to read Excel file",
        );
      } finally {
        setMenuImporting(false);
      }
    };
    reader.onerror = () => {
      setMenuImporting(false);
      setMenuImportStatus("Could not read the selected Excel file");
    };
    reader.readAsArrayBuffer(file);
  };

  const saveImportedMenus = async () => {
    if (pendingMenus.length === 0) {
      setMenuImportStatus("Choose an Excel file and review its rows first");
      return;
    }

    try {
      setMenuImporting(true);
      setMenuImportStatus("");
      const result = await importMenusToDb(pendingMenus);
      await refreshFromDb();
      setEdit(null);
      setPendingMenus([]);
      window.alert(`Imported ${result.imported} menu item(s) successfully`);
    } catch (error) {
      setMenuImportStatus(
        error instanceof Error ? error.message : "Failed to import menu items",
      );
    } finally {
      setMenuImporting(false);
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Menu master</h2>
          <p className="muted">
            Selling price management and menu price history.
          </p>
        </div>
        <div className="item-page-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={exportMenuMasterExcel}
          >
            Export Excel
          </button>
          {user?.role !== "kitchen" && (
            <button
              className="btn"
              onClick={() => {
                setPendingMenus([]);
                setMenuImportStatus("");
                setEdit({
                  ...empty(),
                  portionUnitId:
                    state.units.find((unit) => unit.code === "PLT")?.id ??
                    "u-plate",
                });
              }}
            >
              New menu item
            </button>
          )}
        </div>
      </div>

      <div className="dash-split">
        <div className="card">
          <div className="toolbar">
            <input
              placeholder="Search menu or code"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>

          <table>
            <thead>
              <tr>
                <th>Code</th>
                <th>Menu</th>
                <th>Status</th>
                <th>Latest price</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((menu) => {
                const isExpanded = selectedId === menu.id;
                const latestPrice =
                  menu.priceHistory && menu.priceHistory.length > 0
                    ? menu.priceHistory[menu.priceHistory.length - 1]
                    : null;

                return (
                  <Fragment key={menu.id}>
                    <tr
                      onClick={() =>
                        setSelectedId((prev) =>
                          prev === menu.id ? null : menu.id,
                        )
                      }
                      style={{ cursor: "pointer" }}
                    >
                      <td>{menu.code}</td>
                      <td>{menu.name}</td>
                      <td>
                        {menu.recipeId
                          ? "Recipe generated"
                          : "Awaiting menu recipe"}
                      </td>
                      <td className="num">
                        {latestPrice
                          ? fmtMoney(latestPrice.price)
                          : fmtMoney(menu.sellingPrice)}
                      </td>
                      <td>
                        <div className="row-actions">
                          <button
                            className="btn ghost small"
                            onClick={() => setEdit(menu)}
                          >
                            Edit
                          </button>
                          <button
                            className="btn ghost small"
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              navigate("/menu-recipes", {
                                state: { menuMasterId: menu.id },
                              });
                            }}
                          >
                            {menu.recipeId
                              ? "Edit menu recipe"
                              : "Create menu recipe"}
                          </button>
                          <span className="caret">
                            {isExpanded ? "▾" : "▸"}
                          </span>
                          {user?.role !== "kitchen" && (
                            <button
                              className="icon-btn"
                              type="button"
                              title="Delete menu"
                              aria-label="Delete menu"
                              onClick={() => handleDelete(menu.code)}
                            >
                              🗑
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="recipe-detail-row">
                        <td colSpan={5}>
                          <div className="recipe-detail-panel">
                            <div className="recipe-detail-header">
                              <div>
                                <strong>{menu.name}</strong>
                                <div className="muted">
                                  {menu.recipeId
                                    ? `Menu recipe: ${menu.recipeId}`
                                    : "Menu recipe not generated"}
                                </div>
                              </div>
                              <div className="num">
                                <div className="muted">Current price</div>
                                <strong>{fmtMoney(menu.sellingPrice)}</strong>
                              </div>
                            </div>

                            <div
                              className="stack gap-small"
                              style={{ marginBottom: 16 }}
                            >
                              <label>Update selling price</label>
                              <div style={{ display: "flex", gap: 8 }}>
                                <input
                                  type="number"
                                  min={0}
                                  step="0.01"
                                  defaultValue={menu.sellingPrice}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      const val = Number(
                                        (e.target as HTMLInputElement).value,
                                      );
                                      if (!Number.isNaN(val))
                                        applyPrice(menu, val);
                                    }
                                  }}
                                />
                                <button
                                  className="btn"
                                  onClick={(e) => {
                                    const input =
                                      e.currentTarget.parentElement?.querySelector(
                                        "input",
                                      ) as HTMLInputElement | null;
                                    const val = Number(
                                      input?.value ?? menu.sellingPrice,
                                    );
                                    if (!Number.isNaN(val))
                                      applyPrice(menu, val);
                                  }}
                                >
                                  Save price
                                </button>
                              </div>
                            </div>

                            <h4 style={{ margin: "8px 0" }}>Price history</h4>
                            {menu.priceHistory &&
                            menu.priceHistory.length > 0 ? (
                              <div className="recipe-batch-list">
                                {menu.priceHistory
                                  .slice()
                                  .reverse()
                                  .map((entry) => (
                                    <div
                                      key={entry.id}
                                      className="recipe-batch-item"
                                    >
                                      <div className="recipe-batch-header">
                                        <strong>{fmtMoney(entry.price)}</strong>
                                        <span className="batch-tag">
                                          {new Date(
                                            entry.changedAt,
                                          ).toLocaleString()}
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                              </div>
                            ) : (
                              <p className="muted">No price history yet.</p>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="card">
          {selected ? (
            <>
              <h3 style={{ fontFamily: "Fraunces, serif", marginTop: 0 }}>
                {selected.name}
              </h3>
              <div className="muted" style={{ marginBottom: 12 }}>
                Current price:{" "}
                <strong style={{ color: "var(--ink)" }}>
                  {fmtMoney(selected.sellingPrice)}
                </strong>
              </div>

              <div className="stack gap-small" style={{ marginBottom: 16 }}>
                <label>Update selling price</label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    defaultValue={selected.sellingPrice}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        const val = Number(
                          (e.target as HTMLInputElement).value,
                        );
                        if (!Number.isNaN(val)) applyPrice(selected, val);
                      }
                    }}
                  />
                  <button
                    className="btn"
                    onClick={(e) => {
                      const input =
                        e.currentTarget.parentElement?.querySelector(
                          "input",
                        ) as HTMLInputElement | null;
                      const val = Number(input?.value ?? selected.sellingPrice);
                      if (!Number.isNaN(val)) applyPrice(selected, val);
                    }}
                  >
                    Save price
                  </button>
                </div>
              </div>

              <h4 style={{ margin: "8px 0" }}>Price history</h4>
              {selected.priceHistory && selected.priceHistory.length > 0 ? (
                <div className="recipe-batch-list">
                  {selected.priceHistory
                    .slice()
                    .reverse()
                    .map((entry) => (
                      <div key={entry.id} className="recipe-batch-item">
                        <div className="recipe-batch-header">
                          <strong>{fmtMoney(entry.price)}</strong>
                          <span className="batch-tag">
                            {new Date(entry.changedAt).toLocaleString()}
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              ) : (
                <p className="muted">No price history yet.</p>
              )}
            </>
          ) : (
            <p className="muted">Select a menu item to view pricing details.</p>
          )}
        </div>
      </div>

      {edit && (
        <Modal
          title={
            edit.id
              ? "Edit menu"
              : pendingMenus.length > 0
                ? "Import menus — review before saving"
                : "New menu"
          }
          onClose={() => {
            setPendingMenus([]);
            setMenuImportStatus("");
            setEdit(null);
          }}
        >
          {!edit.id && (
            <div className="excel-upload-panel">
              <div>
                <strong>Import menu master from Excel</strong>
                <p className="muted">
                  Columns: Menu name, Portion qty, Portion unit, Selling price.
                  Portion unit accepts a unit code or name.
                </p>
              </div>
              <div className="excel-upload-actions">
                <button
                  type="button"
                  className="btn ghost"
                  onClick={downloadMenuTemplate}
                >
                  Download template
                </button>
                <label className="btn file-upload">
                  {menuImporting ? "Please wait..." : "Choose Excel file"}
                  <input
                    type="file"
                    accept=".xlsx,.xls"
                    disabled={menuImporting}
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.currentTarget.value = "";
                      if (file) uploadMenuExcel(file);
                    }}
                  />
                </label>
              </div>
            </div>
          )}

          {pendingMenus.length === 0 ? (
            <div className="form-grid">
              <div>
                <label>Code</label>
                <input
                  value={edit.code}
                  placeholder={edit.id ? "" : "Generated automatically"}
                  readOnly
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
                <label>Portion qty</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={edit.portionQty}
                  onChange={(e) =>
                    setEdit({
                      ...edit,
                      portionQty: Number(e.target.value || 0),
                    })
                  }
                />
              </div>
              <div>
                <label>Portion unit</label>
                <select
                  value={edit.portionUnitId}
                  onChange={(e) =>
                    setEdit({ ...edit, portionUnitId: e.target.value })
                  }
                >
                  {state.units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.code} — {unit.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label>Selling price</label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={edit.sellingPrice}
                  onChange={(e) =>
                    setEdit({
                      ...edit,
                      sellingPrice: Number(e.target.value || 0),
                    })
                  }
                />
              </div>
            </div>
          ) : (
            <div className="purchase-grid-wrap">
              <div className="purchase-grid-actions">
                <strong>Menu import review</strong>
                <span className="muted">{pendingMenus.length} row(s)</span>
              </div>
              <table className="purchase-grid">
                <thead>
                  <tr>
                    <th>Menu name</th>
                    <th>Portion qty</th>
                    <th>Portion unit</th>
                    <th>Selling price</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingMenus.map((menu, index) => {
                    const unit = state.units.find(
                      (candidate) => candidate.id === menu.portionUnitId,
                    );
                    return (
                      <tr key={`${menu.name}-${index}`}>
                        <td>{menu.name}</td>
                        <td>{menu.portionQty}</td>
                        <td>{unit?.code ?? menu.portionUnitId}</td>
                        <td>{fmtMoney(menu.sellingPrice)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {menuImportStatus && (
            <p className="upload-status">{menuImportStatus}</p>
          )}

          <div className="modal-actions">
            <button
              className="btn ghost"
              onClick={() => {
                setPendingMenus([]);
                setMenuImportStatus("");
                setEdit(null);
              }}
            >
              Cancel
            </button>
            {pendingMenus.length > 0 ? (
              <button
                className="btn"
                onClick={() => void saveImportedMenus()}
                disabled={menuImporting}
              >
                {menuImporting ? "Importing..." : "Import menus"}
              </button>
            ) : (
              <button
                className="btn"
                onClick={() => {
                  void persist(edit);
                }}
              >
                Save menu
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

export const MenuPage = Menu;
