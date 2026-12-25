import { Fragment, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Modal } from "../components/Modal";
import { fmtMoney } from "../lib/units";
import { deleteMenuFromDb, saveMenuToDb, useStore } from "../store/db";
import type { MenuItem } from "../types";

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

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Menu master</h2>
          <p className="muted">
            Selling price management and menu price history.
          </p>
        </div>
        {user?.role !== "kitchen" && (
          <button
            className="btn"
            onClick={() =>
              setEdit({
                ...empty(),
                portionUnitId:
                  state.units.find((unit) => unit.code === "PLT")?.id ??
                  "u-plate",
              })
            }
          >
            New menu item
          </button>
        )}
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
          title={edit.id ? "Edit menu" : "New menu"}
          onClose={() => setEdit(null)}
        >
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
                  setEdit({ ...edit, portionQty: Number(e.target.value || 0) })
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

          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button
              className="btn"
              onClick={() => {
                void persist(edit);
              }}
            >
              Save menu
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

export const MenuPage = Menu;
