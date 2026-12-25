import { useState } from "react";
import { Modal } from "../components/Modal";
import { deleteUnitFromDb, saveUnitToDb, useStore } from "../store/db";
import type { Unit } from "../types";

export function Units() {
  const { state, refreshFromDb } = useStore();
  const [edit, setEdit] = useState<Unit | null>(null);
  const [saving, setSaving] = useState(false);

  const persist = async (unit: Unit) => {
    const name = unit.name.trim();
    if (!name) {
      alert("Unit name is required.");
      return;
    }

    const code = unit.code.trim().toUpperCase();
    if (!unit.id) {
      const duplicateName = state.units.find(
        (existing) => existing.name.trim().toLowerCase() === name.toLowerCase(),
      );
      if (duplicateName) {
        alert(
          `Duplicate unit name: "${duplicateName.name}" already exists (${duplicateName.code}).`,
        );
        return;
      }
      if (code) {
        const duplicateCode = state.units.find(
          (existing) => existing.code.trim().toUpperCase() === code,
        );
        if (duplicateCode) {
          alert(`Duplicate unit code: "${duplicateCode.code}" already exists.`);
          return;
        }
      }
    }

    try {
      setSaving(true);
      await saveUnitToDb({
        id: unit.id || undefined,
        code,
        name,
        kind: unit.kind,
        isBase: unit.isBase,
      });
      await refreshFromDb();
      setEdit(null);
    } catch (error) {
      alert(error instanceof Error ? error.message : "Failed to save unit");
    } finally {
      setSaving(false);
    }
  };

  const deleteUnit = async (unit: Unit) => {
    if (
      !window.confirm(
        `Delete unit "${unit.name}" (${unit.code})? This cannot be undone.`,
      )
    ) {
      return;
    }

    try {
      setSaving(true);
      await deleteUnitFromDb(unit.code);
      await refreshFromDb();
    } catch (error) {
      alert(error instanceof Error ? error.message : "Failed to delete unit");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>Unit master</h2>
          <p className="muted">
            Weight, volume and count units used on items, recipes and purchases.
          </p>
        </div>
        <button
          className="btn"
          onClick={() =>
            setEdit({
              id: "",
              code: "",
              name: "",
              kind: "weight",
              isBase: false,
            })
          }
        >
          New unit
        </button>
      </div>
      <div className="card">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Kind</th>
              <th>Base</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {state.units.map((u) => (
              <tr key={u.id}>
                <td>{u.code}</td>
                <td>{u.name}</td>
                <td>{u.kind}</td>
                <td>{u.isBase ? "Yes" : "No"}</td>
                <td>
                  <div className="row-actions">
                    <button
                      className="btn ghost small"
                      onClick={() => setEdit(u)}
                    >
                      Edit
                    </button>
                    <button
                      className="icon-btn"
                      type="button"
                      title={`Delete ${u.name}`}
                      aria-label={`Delete ${u.name}`}
                      onClick={() => deleteUnit(u)}
                      disabled={saving}
                    >
                      🗑
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal
          title={edit.id ? "Edit unit" : "New unit"}
          onClose={() => setEdit(null)}
        >
          <div className="form-grid">
            <div>
              <label>Code</label>
              <input
                value={edit.code}
                placeholder={edit.id ? "" : "Generated automatically"}
                disabled={Boolean(edit.id)}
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
                  setEdit({ ...edit, kind: e.target.value as Unit["kind"] })
                }
              >
                <option value="weight">Weight</option>
                <option value="volume">Volume</option>
                <option value="count">Count</option>
              </select>
            </div>
            <div>
              <label>Is base</label>
              <select
                value={edit.isBase ? "y" : "n"}
                onChange={(e) =>
                  setEdit({ ...edit, isBase: e.target.value === "y" })
                }
              >
                <option value="n">No</option>
                <option value="y">Yes</option>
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
              {saving ? "Saving..." : "Save unit"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
