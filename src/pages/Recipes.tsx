import { Fragment, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { Modal } from "../components/Modal";
import { importRecipesToDb, saveRecipeToDb, uid, useStore } from "../store/db";
import { costPerKg, explodeRecipe, recipeCost } from "../lib/costing";
import { convertToKg, fmtMoney, fmtQty, unitCode } from "../lib/units";
import type { Recipe, RecipeKind, RecipeLine } from "../types";

function blankLine(): RecipeLine {
  return { id: uid("ln"), source: "item", refId: "", qty: 0, unitId: "u-g" };
}

function blankRecipe(kind: RecipeKind = "sub"): Recipe {
  return {
    id: "",
    code: "",
    name: "",
    kind,
    menuMasterId: kind === "menu" ? "" : undefined,
    yieldQty: 1,
    yieldUnitId: "u-kg",
    notes: "",
    lines: [blankLine()],
  };
}

export function Recipes({ kind = "sub" }: { kind?: "sub" | "menu" }) {
  const { state, refreshFromDb } = useStore();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const [edit, setEdit] = useState<Recipe | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(
    state.recipes.find(
      (r) =>
        r.kind === kind && r.code === (kind === "sub" ? "SR-001" : "RC-001"),
    )?.id ?? null,
  );
  const [importModal, setImportModal] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState("");
  const [pendingRecipes, setPendingRecipes] = useState<
    Array<{
      recipeName: string;
      totalQuantity: number;
      prepDate: string;
      ingredients: Array<{ itemName: string; quantity: number }>;
    }>
  >([]);

  useEffect(() => {
    const menuMasterId = (location.state as { menuMasterId?: string } | null)
      ?.menuMasterId;
    if (kind !== "menu" || !menuMasterId) return;

    const master = state.menu.find((item) => item.id === menuMasterId);
    if (!master) return;

    const existingRecipe = state.recipes.find(
      (recipe) => recipe.kind === "menu" && recipe.code === master.recipeId,
    );
    setEdit(
      existingRecipe
        ? { ...structuredClone(existingRecipe), menuMasterId: master.id }
        : {
            ...blankRecipe("menu"),
            menuMasterId: master.id,
            code: master.code,
            name: master.name,
          },
    );
    navigate(location.pathname, { replace: true, state: null });
  }, [
    kind,
    location.pathname,
    location.state,
    navigate,
    state.menu,
    state.recipes,
  ]);

  const rows = useMemo(
    () =>
      state.recipes.filter(
        (r) =>
          r.kind === kind &&
          `${r.code} ${r.name}`
            .toLocaleLowerCase()
            .includes(searchQuery.trim().toLocaleLowerCase()),
      ),
    [state.recipes, kind, searchQuery],
  );

  const persist = async (recipe: Recipe) => {
    if (recipe.kind === "menu") {
      const menuMaster = state.menu.find(
        (item) => item.id === recipe.menuMasterId,
      );
      if (!menuMaster) {
        window.alert("Select a menu master before saving the menu recipe.");
        return;
      }
      recipe = { ...recipe, code: menuMaster.code, name: menuMaster.name };
    }

    const cleaned = {
      ...recipe,
      lines: recipe.lines.filter((l) => l.refId && l.qty > 0),
    };

    try {
      await saveRecipeToDb(cleaned);
      await refreshFromDb();
      setEdit(null);
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Failed to save recipe",
      );
    }
  };

  const downloadRecipeTemplate = () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      [
        "Ingredients",
        "Qty",
        "Rate",
        "Value",
        "Final Batter/Sauce/Masala/etc in KG/Ltr",
        "Raw Material Amount",
      ],
      ["Idli Batter", "", "", "", "", ""],
      ["Urad Dal", 3, 160, 480, 22.5, 31.52666667],
      ["Idli Rawa", 6, 38, 228, "", ""],
    ]);
    sheet["!cols"] = [
      { wch: 24 },
      { wch: 12 },
      { wch: 12 },
      { wch: 12 },
      { wch: 34 },
      { wch: 20 },
    ];
    XLSX.utils.book_append_sheet(workbook, sheet, "Component Recipes");
    XLSX.writeFile(workbook, "component-recipe-import-template.xlsx");
  };

  const uploadRecipeExcel = (file: File) => {
    setImporting(true);
    setImportStatus("");

    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const bytes = new Uint8Array(event.target?.result as ArrayBuffer);
        const workbook = XLSX.read(bytes, { type: "array", cellDates: true });
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        if (!sheet) throw new Error("The Excel file has no worksheets");

        const matrix = XLSX.utils.sheet_to_json<(string | number)[]>(sheet, {
          header: 1,
          defval: "",
          raw: true,
        });
        if (matrix.length === 0)
          throw new Error("The Excel worksheet is empty");

        const normalized = (value: unknown) =>
          String(value ?? "")
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "");

        const headerIndex = matrix.findIndex((row) =>
          row.some((cell) => normalized(cell).includes("ingredient")),
        );
        if (headerIndex < 0)
          throw new Error("Required column 'Ingredients' was not found");

        const header = matrix[headerIndex].map(normalized);
        const qtyColumn = Math.max(
          0,
          header.findIndex(
            (headerName) =>
              headerName === "qty" ||
              headerName.startsWith("qty") ||
              headerName.includes("quantity"),
          ),
        );
        const finalColumnCandidates = header
          .map((headerName, columnIndex) => ({ headerName, columnIndex }))
          .filter(
            ({ headerName }) =>
              (headerName.includes("final") ||
                headerName.includes("yield") ||
                headerName.includes("totalquantity") ||
                headerName.includes("preparedquantity")) &&
              (headerName.includes("batter") ||
                headerName.includes("sauce") ||
                headerName.includes("masala") ||
                headerName.includes("kg") ||
                headerName.includes("ltr") ||
                headerName.includes("yield") ||
                headerName.includes("quantity") ||
                headerName.includes("prepared")),
          );
        const finalColumn = finalColumnCandidates[0]?.columnIndex ?? 4;

        const prepDate = new Date().toISOString().slice(0, 10);
        const parsed: typeof pendingRecipes = [];
        let current: (typeof pendingRecipes)[number] | null = null;

        for (
          let rowIndex = headerIndex + 1;
          rowIndex < matrix.length;
          rowIndex += 1
        ) {
          const row = matrix[rowIndex];
          if (!row) continue;

          const first = String(row[0] ?? "").trim();
          const qtyValue = Number(
            String(row[qtyColumn] ?? "").replace(/,/g, ""),
          );
          const hasQty = Number.isFinite(qtyValue) && qtyValue > 0;

          if (first && !hasQty) {
            if (/^(ingredients?|item|recipe)$/i.test(first)) continue;

            if (current) parsed.push(current);
            current = {
              recipeName: first,
              totalQuantity: 0,
              prepDate,
              ingredients: [],
            };
            continue;
          }

          if (current && first && hasQty) {
            current.ingredients.push({ itemName: first, quantity: qtyValue });

            const finalValue = Number(
              String(row[finalColumn] ?? "").replace(/,/g, ""),
            );
            if (Number.isFinite(finalValue) && finalValue > 0) {
              current.totalQuantity = finalValue;
            }
          }
        }

        if (current) parsed.push(current);

        const errors: string[] = [];
        parsed.forEach((recipe) => {
          if (recipe.ingredients.length === 0) {
            errors.push(`Recipe "${recipe.recipeName}" has no ingredients`);
          }
          if (!(recipe.totalQuantity > 0)) {
            errors.push(
              `Recipe "${recipe.recipeName}" needs a value in the final quantity column`,
            );
          }
        });

        if (errors.length > 0) throw new Error(errors.slice(0, 5).join(" • "));
        if (parsed.length === 0)
          throw new Error("No recipe sections were found in the Excel file");

        setPendingRecipes(parsed);
        setImportStatus(
          `Parsed ${parsed.length} component recipe(s). Review below, then save.`,
        );
      } catch (error) {
        setImportStatus(
          error instanceof Error ? error.message : "Failed to import recipes",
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

  const saveImportedRecipes = async () => {
    if (pendingRecipes.length === 0) {
      setImportStatus("Choose an Excel file and review it first");
      return;
    }

    try {
      setImporting(true);
      const result = await importRecipesToDb(pendingRecipes);
      await refreshFromDb();
      setPendingRecipes([]);
      setImportStatus(
        `Imported ${result.imported} component recipe(s) successfully`,
      );
    } catch (error) {
      setImportStatus(
        error instanceof Error ? error.message : "Failed to import recipes",
      );
    } finally {
      setImporting(false);
    }
  };

  const isComponent = kind === "sub";
  const matchingComponent =
    edit !== null &&
    !edit.id &&
    edit.kind === "sub" &&
    state.recipes.some(
      (recipe) =>
        recipe.kind === "sub" &&
        recipe.name.trim().toLocaleLowerCase() ===
          edit.name.trim().toLocaleLowerCase(),
    );

  return (
    <div>
      <div className="page-head">
        <div>
          <h2>{isComponent ? "Component recipes" : "Menu recipes"}</h2>
          <p className="muted">
            {isComponent
              ? "Batch-wise preparation logs for each component recipe, including timestamp, yield and cost changes."
              : "Menu recipe modules that convert component recipes into plated outputs."}
          </p>
        </div>
        <button className="btn" onClick={() => setEdit(blankRecipe(kind))}>
          New {isComponent ? "component recipe" : "menu recipe"}
        </button>
      </div>
      <div className="item-page-actions">
        {isComponent && (
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              setPendingRecipes([]);
              setImportStatus("");
              setImportModal(true);
            }}
          >
            Import Excel
          </button>
        )}
        <button className="btn" onClick={() => setEdit(blankRecipe(kind))}>
          New {isComponent ? "component recipe" : "menu recipe"}
        </button>
      </div>
      <div className="card">
        <div className="toolbar">
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={`Search ${isComponent ? "component" : "menu"} recipes by code or name`}
            aria-label={`Search ${isComponent ? "component" : "menu"} recipes by code or name`}
          />
        </div>
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Latest</th>
              <th className="num">Batch cost</th>
              <th className="num">/ kg</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const kg = costPerKg(state, r);
              const isExpanded = expandedId === r.id;
              const latestBatch =
                r.batches && r.batches.length > 0
                  ? [...r.batches].sort(
                      (a, b) =>
                        new Date(b.madeAt).getTime() -
                        new Date(a.madeAt).getTime(),
                    )[0]
                  : null;

              const latestBatchCost =
                latestBatch && r.kind === "sub"
                  ? (() => {
                      const recipeTotal = recipeCost(state, r).total;
                      const batchShare =
                        Math.max(r.yieldQty, 0.0001) > 0
                          ? latestBatch.qty / Math.max(r.yieldQty, 0.0001)
                          : 0;
                      return recipeTotal * batchShare;
                    })()
                  : recipeCost(state, r).total;

              const latestPerKg =
                latestBatch && r.kind === "sub"
                  ? (() => {
                      const kgValue = convertToKg(
                        state,
                        latestBatch.qty,
                        latestBatch.unitId,
                      );
                      return kgValue && kgValue > 0
                        ? latestBatchCost / kgValue
                        : kg.perKg;
                    })()
                  : kg.perKg;

              return (
                <Fragment key={r.id}>
                  <tr
                    onClick={() =>
                      setExpandedId((prev) => (prev === r.id ? null : r.id))
                    }
                    style={{ cursor: "pointer" }}
                  >
                    <td>{r.code}</td>
                    <td>
                      {r.name}{" "}
                      <span className={`tag ${r.kind}`}>
                        {r.kind === "sub" ? "component" : "menu"}
                      </span>
                    </td>
                    <td>
                      {latestBatch ? (
                        <div className="latest-summary">
                          <strong>{fmtQty(latestBatch.qty)}</strong>
                          <span>{unitCode(state, latestBatch.unitId)}</span>
                        </div>
                      ) : (
                        <span className="muted">No batch</span>
                      )}
                    </td>
                    <td className="num">{fmtMoney(latestBatchCost)}</td>
                    <td className="num">
                      {latestPerKg == null ? "—" : fmtMoney(latestPerKg)}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          className="btn ghost small"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEdit({
                              ...structuredClone(r),
                              menuMasterId:
                                r.menuMasterId ??
                                (r.kind === "menu" ? r.code : undefined),
                            });
                          }}
                        >
                          Edit
                        </button>
                        <span className="caret">{isExpanded ? "▾" : "▸"}</span>
                      </div>
                    </td>
                  </tr>
                  {isExpanded && (
                    <tr className="recipe-detail-row">
                      <td colSpan={6}>
                        <div className="recipe-detail-panel">
                          <div className="recipe-detail-header">
                            <div>
                              <strong>{r.name}</strong>
                              <div className="muted">
                                {r.notes || "No notes"}
                              </div>
                            </div>
                            <div className="num">
                              <div className="muted">Yield</div>
                              <strong>
                                {fmtQty(r.yieldQty)}{" "}
                                {unitCode(state, r.yieldUnitId)}
                              </strong>
                            </div>
                          </div>

                          {r.kind === "sub" &&
                          r.batches &&
                          r.batches.length > 0 ? (
                            <div className="batch-list">
                              {r.batches
                                .slice()
                                .sort(
                                  (a, b) =>
                                    new Date(b.madeAt).getTime() -
                                    new Date(a.madeAt).getTime(),
                                )
                                .map((batch) => {
                                  const recipeTotal = recipeCost(
                                    state,
                                    r,
                                  ).total;
                                  const batchShare =
                                    Math.max(r.yieldQty, 0.0001) > 0
                                      ? batch.qty / Math.max(r.yieldQty, 0.0001)
                                      : 0;
                                  const batchCost = recipeTotal * batchShare;
                                  return (
                                    <div
                                      key={batch.id}
                                      className="recipe-batch-item"
                                    >
                                      <div className="recipe-batch-header">
                                        <strong>
                                          {new Date(
                                            batch.madeAt,
                                          ).toLocaleString()}
                                        </strong>
                                        <span className="batch-tag">
                                          {fmtQty(batch.qty)}{" "}
                                          {unitCode(state, batch.unitId)}
                                        </span>
                                      </div>
                                      <div className="recipe-batch-meta">
                                        <span>
                                          Batch cost: {fmtMoney(batchCost)}
                                        </span>
                                        <span>
                                          Cost /{" "}
                                          {unitCode(state, r.yieldUnitId)}:{" "}
                                          {fmtMoney(
                                            recipeTotal /
                                              Math.max(r.yieldQty, 0.0001),
                                          )}
                                        </span>
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          ) : (
                            <p className="muted">
                              No production timestamps available for this
                              recipe.
                            </p>
                          )}

                          <table className="inner-table">
                            <thead>
                              <tr>
                                <th>Line</th>
                                <th className="num">Qty</th>
                                <th className="num">Cost</th>
                              </tr>
                            </thead>
                            <tbody>
                              {explodeRecipe(state, r)
                                .filter((l) => l.path === r.name)
                                .map((l, idx) => (
                                  <tr key={idx}>
                                    <td>
                                      {l.name}
                                      <div className="muted">
                                        {l.source === "recipe"
                                          ? "component recipe"
                                          : "item"}
                                      </div>
                                    </td>
                                    <td className="num">
                                      {fmtQty(l.qty)}{" "}
                                      {unitCode(state, l.unitId)}
                                    </td>
                                    <td className="num">
                                      {l.cost == null
                                        ? l.note
                                        : fmtMoney(l.cost)}
                                    </td>
                                  </tr>
                                ))}
                            </tbody>
                          </table>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="muted" style={{ padding: "12px 0" }}>
            {searchQuery.trim()
              ? "No recipes match your search."
              : "No recipes to display."}
          </p>
        )}
      </div>
      {edit && (
        <Modal
          title={
            edit.id
              ? "Edit recipe"
              : matchingComponent
                ? "New batch for component recipe"
                : "New recipe"
          }
          onClose={() => setEdit(null)}
        >
          {matchingComponent && (
            <p className="muted">
              This name already exists. Saving will add a new batch to that
              component recipe.
            </p>
          )}
          <div className="form-grid">
            {edit.kind === "menu" && (
              <div>
                <label>Menu master (ID)</label>
                <select
                  value={edit.menuMasterId ?? ""}
                  disabled={Boolean(edit.id)}
                  onChange={(e) => {
                    const menu = state.menu.find(
                      (item) => item.id === e.target.value,
                    );
                    setEdit({
                      ...edit,
                      menuMasterId: e.target.value,
                      code: menu?.code ?? "",
                      name: edit.name || menu?.name || "",
                    });
                  }}
                >
                  <option value="">Select menu master</option>
                  {state.menu
                    .filter(
                      (item) => !item.recipeId || item.recipeId === edit.code,
                    )
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.code} — {item.name}
                      </option>
                    ))}
                </select>
              </div>
            )}
            <div>
              <label>Code</label>
              <input
                value={edit.code}
                readOnly={edit.kind === "menu"}
                onChange={(e) => setEdit({ ...edit, code: e.target.value })}
              />
            </div>
            <div>
              <label>Name</label>
              <input
                value={edit.name}
                readOnly={edit.kind === "menu"}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
              />
            </div>
            <div>
              <label>Kind</label>
              <select
                value={edit.kind}
                disabled
                onChange={(e) =>
                  setEdit({ ...edit, kind: e.target.value as RecipeKind })
                }
              >
                <option value="sub">Component recipe</option>
                <option value="menu">Menu recipe</option>
              </select>
            </div>
            <div>
              <label>Yield qty</label>
              <input
                type="number"
                step="any"
                value={edit.yieldQty}
                onChange={(e) =>
                  setEdit({ ...edit, yieldQty: Number(e.target.value) })
                }
              />
            </div>
            <div>
              <label>Yield unit</label>
              <select
                value={edit.yieldUnitId}
                onChange={(e) =>
                  setEdit({ ...edit, yieldUnitId: e.target.value })
                }
              >
                {state.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code}
                  </option>
                ))}
              </select>
            </div>
            <div className="span-2">
              <label>Notes</label>
              <textarea
                value={edit.notes}
                onChange={(e) => setEdit({ ...edit, notes: e.target.value })}
              />
            </div>
          </div>
          <label>Lines</label>
          {edit.lines.map((line, idx) => (
            <div className="line-row" key={line.id}>
              <select
                value={line.source}
                onChange={(e) => {
                  const lines = [...edit.lines];
                  lines[idx] = {
                    ...line,
                    source: e.target.value as RecipeLine["source"],
                    refId: "",
                  };
                  setEdit({ ...edit, lines });
                }}
              >
                <option value="item">Item</option>
                <option value="recipe">Component recipe</option>
              </select>
              <select
                value={line.refId}
                onChange={(e) => {
                  const lines = [...edit.lines];
                  lines[idx] = { ...line, refId: e.target.value };
                  setEdit({ ...edit, lines });
                }}
              >
                <option value="">Select</option>
                {(line.source === "item"
                  ? state.items
                  : state.recipes.filter((r) => r.id !== edit.id)
                ).map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="any"
                value={line.qty}
                onChange={(e) => {
                  const lines = [...edit.lines];
                  lines[idx] = { ...line, qty: Number(e.target.value) };
                  setEdit({ ...edit, lines });
                }}
              />
              <select
                value={line.unitId}
                onChange={(e) => {
                  const lines = [...edit.lines];
                  lines[idx] = { ...line, unitId: e.target.value };
                  setEdit({ ...edit, lines });
                }}
              >
                {state.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.code}
                  </option>
                ))}
              </select>
              <button
                className="btn ghost small"
                onClick={() =>
                  setEdit({
                    ...edit,
                    lines: edit.lines.filter((l) => l.id !== line.id),
                  })
                }
              >
                ×
              </button>
            </div>
          ))}
          <button
            className="btn ghost small"
            onClick={() =>
              setEdit({ ...edit, lines: [...edit.lines, blankLine()] })
            }
          >
            Add line
          </button>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setEdit(null)}>
              Cancel
            </button>
            <button className="btn" onClick={() => persist(edit)}>
              {matchingComponent ? "Save new batch" : "Save recipe"}
            </button>
          </div>
        </Modal>
      )}
      {importModal && (
        <Modal
          title="Import component recipes — review before saving"
          onClose={() => {
            setImportModal(false);
            setPendingRecipes([]);
            setImportStatus("");
          }}
        >
          <div className="item-import-actions">
            <div>
              <strong>Component Recipe Excel format</strong>
              <p className="muted">
                Recipe names appear in the Ingredients column. Ingredient rows
                contain Qty. Final prepared quantity is taken from the Final
                column.
              </p>
            </div>
            <div className="excel-upload-actions">
              <button
                type="button"
                className="btn ghost"
                onClick={downloadRecipeTemplate}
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
                    if (file) uploadRecipeExcel(file);
                  }}
                />
              </label>
            </div>
          </div>

          {importStatus && <p className="upload-status">{importStatus}</p>}

          {pendingRecipes.length > 0 && (
            <div className="purchase-grid-wrap">
              <div className="purchase-grid-actions">
                <strong>Recipe review grid</strong>
                <span className="muted">{pendingRecipes.length} recipe(s)</span>
              </div>
              <table className="purchase-grid recipe-import-grid">
                <thead>
                  <tr>
                    <th>Recipe Code</th>
                    <th>Recipe Name</th>
                    <th>Subrecipe</th>
                    <th>Menu Item</th>
                    <th className="num">Total Qty</th>
                    <th>Prep Date</th>
                    <th>Ingredients</th>
                  </tr>
                </thead>
                <tbody>
                  {pendingRecipes.map((recipe, index) => (
                    <tr key={`${recipe.recipeName}-${index}`}>
                      <td>Generated</td>
                      <td>{recipe.recipeName}</td>
                      <td>Yes</td>
                      <td>
                        {/menu|plate|platter|main course|thali/i.test(
                          recipe.recipeName,
                        )
                          ? "Yes"
                          : "No"}
                      </td>
                      <td className="num">{recipe.totalQuantity}</td>
                      <td>{recipe.prepDate}</td>
                      <td>
                        {recipe.ingredients
                          .map(
                            (ingredient) =>
                              `${ingredient.itemName}: ${ingredient.quantity}`,
                          )
                          .join("; ")}
                      </td>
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
                setPendingRecipes([]);
                setImportStatus("");
              }}
            >
              Cancel
            </button>
            <button
              className="btn"
              onClick={saveImportedRecipes}
              disabled={importing || pendingRecipes.length === 0}
            >
              {importing ? "Importing..." : "Save recipes"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
