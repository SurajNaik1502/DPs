import { Fragment, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import * as XLSX from "xlsx";
import { Modal } from "../components/Modal";
import {
  deleteRecipeBatchFromDb,
  deleteRecipeFromDb,
  importRecipesToDb,
  saveRecipeBatchToDb,
  saveRecipeToDb,
  uid,
  useStore,
} from "../store/db";
import { costPerKg, explodeRecipe, recipeCost } from "../lib/costing";
import {
  convertQty,
  convertToKg,
  fmtMoney,
  fmtQty,
  unitCode,
} from "../lib/units";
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

function localDateTimeValue(value: string | Date = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

function usesEstimatedKgConversion(
  state: ReturnType<typeof useStore>["state"],
  unitId: string,
) {
  const unit = state.units.find((candidate) => candidate.id === unitId);
  const kgUnitId = state.units.find(
    (candidate) => candidate.code.toUpperCase() === "KG",
  )?.id;
  return Boolean(
    unit?.kind === "volume" &&
    kgUnitId &&
    convertQty(state, 1, unitId, kgUnitId) == null,
  );
}

export function Recipes({ kind = "sub" }: { kind?: "sub" | "menu" }) {
  const { state, refreshFromDb } = useStore();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");
  const [edit, setEdit] = useState<Recipe | null>(null);
  const [menuMasterSearch, setMenuMasterSearch] = useState<string | null>(null);
  const [itemSearch, setItemSearch] = useState<Record<string, string>>({});
  const [activeAutocomplete, setActiveAutocomplete] = useState<string | null>(
    null,
  );
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [cloningBatch, setCloningBatch] = useState(false);
  const [batchPrepDate, setBatchPrepDate] = useState(() =>
    localDateTimeValue(),
  );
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

  const normalizeAutocomplete = (value: string) =>
    value.toLocaleLowerCase().replace(/[^a-z0-9]/g, "");

  useEffect(() => {
    const menuMasterId = (location.state as { menuMasterId?: string } | null)
      ?.menuMasterId;
    if (kind !== "menu" || !menuMasterId) return;

    const master = state.menu.find((item) => item.id === menuMasterId);
    if (!master) return;

    const existingRecipe = state.recipes.find(
      (recipe) => recipe.kind === "menu" && recipe.code === master.recipeId,
    );
    setMenuMasterSearch(null);
    setItemSearch({});
    setActiveAutocomplete(null);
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

    if (recipe.kind === "sub" && recipe.id) {
      const duplicate = state.recipes.find(
        (candidate) =>
          candidate.kind === "sub" &&
          candidate.id !== recipe.id &&
          candidate.name.trim().toLocaleLowerCase() ===
            recipe.name.trim().toLocaleLowerCase(),
      );
      if (duplicate) {
        window.alert(
          `A component recipe named "${duplicate.name}" already exists (${duplicate.code}).`,
        );
        return;
      }
    }

    const cleaned = {
      ...recipe,
      lines: recipe.lines.filter((l) => l.refId && l.qty > 0),
    };

    try {
      if (editingBatchId && recipe.kind === "sub") {
        const batchRecipe = { ...cleaned, yieldUnitId: recipe.yieldUnitId };
        const total = recipeCost(state, batchRecipe).total;
        const kg = convertToKg(state, recipe.yieldQty, recipe.yieldUnitId);
        await saveRecipeBatchToDb(recipe.code, editingBatchId, {
          prepDate: batchPrepDate,
          yieldQty: recipe.yieldQty,
          yieldUnitId: recipe.yieldUnitId,
          batchCost: total,
          costPerKg: kg && kg > 0 ? total / kg : undefined,
          lines: cleaned.lines,
        });
      } else {
        const total =
          recipe.kind === "sub" ? recipeCost(state, cleaned).total : undefined;
        const kg =
          recipe.kind === "sub"
            ? convertToKg(state, recipe.yieldQty, recipe.yieldUnitId)
            : null;
        await saveRecipeToDb({
          ...cleaned,
          prepDate: batchPrepDate,
          batchCost: total,
          costPerKg: total != null && kg && kg > 0 ? total / kg : undefined,
        });
      }
      await refreshFromDb();
      setEdit(null);
      setMenuMasterSearch(null);
      setItemSearch({});
      setActiveAutocomplete(null);
      setEditingBatchId(null);
      setCloningBatch(false);
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Failed to save recipe",
      );
    }
  };

  const deleteRecipe = async (recipe: Recipe) => {
    if (
      !window.confirm(
        recipe.kind === "sub"
          ? `Delete component recipe "${recipe.name}" and all its batches?`
          : `Delete menu recipe "${recipe.name}"? Its menu master will remain available.`,
      )
    )
      return;
    try {
      await deleteRecipeFromDb(recipe.code);
      await refreshFromDb();
      setExpandedId((current) => (current === recipe.id ? null : current));
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Failed to delete recipe",
      );
    }
  };

  const deleteBatch = async (recipe: Recipe, batchId: string) => {
    if (!window.confirm(`Delete this batch of "${recipe.name}"?`)) return;
    try {
      await deleteRecipeBatchFromDb(recipe.code, batchId);
      await refreshFromDb();
    } catch (error) {
      window.alert(
        error instanceof Error ? error.message : "Failed to delete batch",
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

  const exportRecipesExcel = () => {
    const recipes = state.recipes.filter((recipe) => recipe.kind === kind);
    const recipeSheet = XLSX.utils.aoa_to_sheet([
      [
        "ID",
        "Code",
        "Name",
        "Kind",
        "Yield Quantity",
        "Yield Unit",
        "Notes",
        "Menu Master Code",
        "Menu Master Name",
        "Current Recipe Cost",
        "Current Cost / Yield Unit",
        "Current Cost / kg",
        "Selling Price",
      ],
      ...recipes.map((recipe) => {
        const total = recipeCost(state, recipe).total;
        const menuMaster = state.menu.find(
          (menu) =>
            menu.id === recipe.menuMasterId || menu.code === recipe.code,
        );
        return [
          recipe.id,
          recipe.code,
          recipe.name,
          recipe.kind === "sub" ? "Component" : "Menu",
          recipe.yieldQty,
          unitCode(state, recipe.yieldUnitId),
          recipe.notes,
          menuMaster?.code ?? "",
          menuMaster?.name ?? "",
          total,
          recipe.yieldQty > 0 ? total / recipe.yieldQty : "",
          costPerKg(state, recipe).perKg ?? "",
          recipe.sellingPrice ?? "",
        ];
      }),
    ]);

    const recipeLineSheet = XLSX.utils.aoa_to_sheet([
      [
        "Recipe ID",
        "Recipe Code",
        "Recipe Name",
        "Line ID",
        "Source Type",
        "Reference Code",
        "Reference Name",
        "Quantity",
        "Unit",
      ],
      ...recipes.flatMap((recipe) =>
        recipe.lines.map((line) => {
          const reference =
            line.source === "item"
              ? state.items.find((item) => item.id === line.refId)
              : state.recipes.find(
                  (candidate) => candidate.id === line.refId,
                );
          return [
            recipe.id,
            recipe.code,
            recipe.name,
            line.id,
            line.source,
            reference?.code ?? line.refId,
            reference?.name ?? "",
            line.qty,
            unitCode(state, line.unitId),
          ];
        }),
      ),
    ]);

    const batchRows: unknown[][] = [
      [
        "Batch ID",
        "Recipe Code",
        "Recipe Name",
        "Prepared At",
        "Yield Quantity",
        "Yield Unit",
        "Current Cost at Latest Purchase Rates",
        "Current Cost / kg",
        "Stored Batch Cost",
        "Stored Cost / kg",
        "Notes",
      ],
    ];
    const batchLineRows: unknown[][] = [
      [
        "Batch ID",
        "Recipe Code",
        "Recipe Name",
        "Line ID",
        "Source Type",
        "Reference Code",
        "Reference Name",
        "Quantity",
        "Unit",
      ],
    ];

    recipes.forEach((recipe) => {
      (recipe.batches ?? []).forEach((batch) => {
        const batchRecipe = {
          ...recipe,
          lines: batch.lines?.length ? batch.lines : recipe.lines,
          yieldQty: batch.qty,
          yieldUnitId: batch.unitId,
        };
        const currentBatchCost = recipeCost(state, batchRecipe).total;
        const yieldKg = convertToKg(state, batch.qty, batch.unitId);
        batchRows.push([
          batch.id,
          recipe.code,
          recipe.name,
          batch.madeAt,
          batch.qty,
          unitCode(state, batch.unitId),
          currentBatchCost,
          yieldKg && yieldKg > 0 ? currentBatchCost / yieldKg : "",
          batch.batchCost ?? "",
          batch.costPerKg ?? "",
          batch.notes ?? "",
        ]);

        (batch.lines ?? []).forEach((line) => {
          const reference =
            line.source === "item"
              ? state.items.find((item) => item.id === line.refId)
              : state.recipes.find(
                  (candidate) => candidate.id === line.refId,
                );
          batchLineRows.push([
            batch.id,
            recipe.code,
            recipe.name,
            line.id,
            line.source,
            reference?.code ?? line.refId,
            reference?.name ?? "",
            line.qty,
            unitCode(state, line.unitId),
          ]);
        });
      });
    });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, recipeSheet, "Recipes");
    XLSX.utils.book_append_sheet(workbook, recipeLineSheet, "Recipe Lines");
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(batchRows),
      "Batches",
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(batchLineRows),
      "Batch Lines",
    );
    XLSX.writeFile(
      workbook,
      kind === "sub"
        ? "component-recipes-export.xlsx"
        : "menu-recipes-export.xlsx",
    );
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

  const startNewRecipe = () => {
    setEditingBatchId(null);
    setCloningBatch(false);
    setBatchPrepDate(localDateTimeValue());
    setMenuMasterSearch(null);
    setItemSearch({});
    setActiveAutocomplete(null);
    setEdit(blankRecipe(kind));
  };

  const menuMasterOptions = state.menu.filter(
    (item) => !item.recipeId || item.recipeId === edit?.code,
  );
  const selectedMenuMaster = state.menu.find(
    (item) => item.id === edit?.menuMasterId,
  );
  const menuMasterValue =
    menuMasterSearch ??
    (selectedMenuMaster
      ? `${selectedMenuMaster.code} — ${selectedMenuMaster.name}`
      : "");
  const menuMasterQuery = normalizeAutocomplete(menuMasterValue);
  const matchingMenuMasters = menuMasterOptions.filter((item) =>
    menuMasterQuery
      ? normalizeAutocomplete(`${item.code} ${item.name}`).includes(
          menuMasterQuery,
        )
      : true,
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
      </div>
      <div className="item-page-actions">
        <button
          type="button"
          className="btn ghost"
          onClick={exportRecipesExcel}
        >
          Export Excel
        </button>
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
        <button className="btn" onClick={startNewRecipe}>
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
        <div className="recipe-table-wrap">
          <table className="recipe-table">
            <thead>
              <tr>
                <th>Code</th>
                <th>Name</th>
                <th>Latest</th>
                <th className="num">Batch cost</th>
                <th
                  className="num"
                  title="For litre-based yields, cost per kg is estimated using 1 L ≈ 1 kg unless an exact conversion is configured."
                >
                  Cost / kg
                </th>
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

                const latestBatchRecipe = latestBatch
                  ? {
                      ...r,
                      lines: latestBatch.lines?.length
                        ? latestBatch.lines
                        : r.lines,
                      yieldQty: latestBatch.qty,
                      yieldUnitId: latestBatch.unitId,
                    }
                  : r;
                const calculatedLatestBatchCost =
                  latestBatch && r.kind === "sub"
                    ? recipeCost(state, latestBatchRecipe).total
                    : recipeCost(state, r).total;
                const latestBatchCost = calculatedLatestBatchCost;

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
                const latestPerKgEstimated = Boolean(
                  latestBatch &&
                  usesEstimatedKgConversion(state, latestBatch.unitId),
                );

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
                        {latestPerKg == null
                          ? "—"
                          : `${latestPerKgEstimated ? "≈ " : ""}${fmtMoney(latestPerKg)}`}
                      </td>
                      <td>
                        <div className="row-actions">
                          <button
                            className="btn ghost small"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingBatchId(null);
                              setCloningBatch(false);
                              setMenuMasterSearch(null);
                              setItemSearch({});
                              setActiveAutocomplete(null);
                              setEdit({
                                ...structuredClone(r),
                                ...(r.kind === "menu"
                                  ? {
                                      menuMasterId:
                                        r.menuMasterId ?? r.code,
                                    }
                                  : {}),
                              });
                            }}
                          >
                            Edit
                          </button>
                          {r.kind === "sub" && (
                            <button
                              type="button"
                              className="recipe-delete-button"
                              aria-label={`Delete component recipe ${r.name}`}
                              title="Delete component recipe"
                              onClick={(e) => {
                                e.stopPropagation();
                                void deleteRecipe(r);
                              }}
                            >
                              <svg
                                aria-hidden="true"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6" />
                              </svg>
                            </button>
                          )}
                          {r.kind === "menu" && (
                            <button
                              type="button"
                              className="recipe-delete-button"
                              aria-label={`Delete menu recipe ${r.name}`}
                              title="Delete menu recipe"
                              onClick={(e) => {
                                e.stopPropagation();
                                void deleteRecipe(r);
                              }}
                            >
                              <svg
                                aria-hidden="true"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="1.8"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              >
                                <path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6" />
                              </svg>
                            </button>
                          )}
                          <span className="caret">
                            {isExpanded ? "▾" : "▸"}
                          </span>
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
                                    const batchRecipe = {
                                      ...r,
                                      lines: batch.lines?.length
                                        ? batch.lines
                                        : r.lines,
                                      yieldQty: batch.qty,
                                      yieldUnitId: batch.unitId,
                                    };
                                    const calculatedCost = recipeCost(
                                      state,
                                      batchRecipe,
                                    ).total;
                                    const batchCost = calculatedCost;
                                    const kg = convertToKg(
                                      state,
                                      batch.qty,
                                      batch.unitId,
                                    );
                                    const batchPerKg =
                                      kg && kg > 0 ? batchCost / kg : null;
                                    const batchPerKgEstimated =
                                      usesEstimatedKgConversion(
                                        state,
                                        batch.unitId,
                                      );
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
                                            {batchPerKgEstimated
                                              ? "Cost / kg (approx.): "
                                              : "Cost / kg: "}
                                            {batchPerKg == null
                                              ? "—"
                                              : `${batchPerKgEstimated ? "≈ " : ""}${fmtMoney(batchPerKg)}`}
                                          </span>
                                          <button
                                            type="button"
                                            className="recipe-delete-button batch-delete-button"
                                            aria-label={`Delete batch from ${r.name} on ${new Date(batch.madeAt).toLocaleString()}`}
                                            title="Delete batch"
                                            onClick={() =>
                                              void deleteBatch(r, batch.id)
                                            }
                                          >
                                            <svg
                                              aria-hidden="true"
                                              viewBox="0 0 24 24"
                                              fill="none"
                                              stroke="currentColor"
                                              strokeWidth="1.8"
                                              strokeLinecap="round"
                                              strokeLinejoin="round"
                                            >
                                              <path d="M3 6h18M8 6V4h8v2m3 0-.9 14H5.9L5 6m4 4v6m6-6v6" />
                                            </svg>
                                          </button>
                                          <button
                                            className="btn ghost small"
                                            onClick={() => {
                                              setEditingBatchId(batch.id);
                                              setCloningBatch(false);
                                              setBatchPrepDate(
                                                localDateTimeValue(
                                                  batch.madeAt,
                                                ),
                                              );
                                              setMenuMasterSearch(null);
                                              setItemSearch({});
                                              setActiveAutocomplete(null);
                                              setEdit({
                                                ...structuredClone(r),
                                                yieldQty: batch.qty,
                                                yieldUnitId: batch.unitId,
                                                lines: structuredClone(
                                                  batch.lines?.length
                                                    ? batch.lines
                                                    : r.lines,
                                                ),
                                              });
                                            }}
                                          >
                                            Edit batch
                                          </button>
                                          <button
                                            type="button"
                                            className="btn ghost small"
                                            aria-label={`Copy batch from ${r.name} on ${new Date(batch.madeAt).toLocaleString()}`}
                                            onClick={() => {
                                              setEditingBatchId(null);
                                              setCloningBatch(true);
                                              setBatchPrepDate(
                                                localDateTimeValue(),
                                              );
                                              setMenuMasterSearch(null);
                                              setItemSearch({});
                                              setActiveAutocomplete(null);
                                              setEdit({
                                                ...structuredClone(r),
                                                id: "",
                                                yieldQty: batch.qty,
                                                yieldUnitId: batch.unitId,
                                                lines: (
                                                  batch.lines?.length
                                                    ? batch.lines
                                                    : r.lines
                                                ).map((line) => ({
                                                  ...structuredClone(line),
                                                  id: uid("ln"),
                                                })),
                                              });
                                            }}
                                          >
                                            Copy batch
                                          </button>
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
        </div>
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
            editingBatchId
              ? "Edit batch"
              : cloningBatch
                ? "New batch from copy"
                : edit.id
                  ? "Edit recipe"
                  : matchingComponent
                    ? "New batch for component recipe"
                    : "New recipe"
          }
          onClose={() => {
            setMenuMasterSearch(null);
            setItemSearch({});
            setActiveAutocomplete(null);
            setEdit(null);
            setCloningBatch(false);
          }}
        >
          {cloningBatch ? (
            <p className="muted">
              Batch values have been copied. Saving creates a new batch and
              leaves the original unchanged.
            </p>
          ) : matchingComponent ? (
            <p className="muted">
              This name already exists. Saving will add a new batch to that
              component recipe.
            </p>
          ) : null}
          <div className="form-grid">
            {(editingBatchId || cloningBatch) && (
              <div>
                <label>Preparation date and time</label>
                <input
                  type="datetime-local"
                  value={batchPrepDate}
                  onChange={(event) => setBatchPrepDate(event.target.value)}
                />
              </div>
            )}
            {edit.kind === "menu" && (
              <div
                className="recipe-autocomplete"
                onBlur={(event) => {
                  const nextTarget = event.relatedTarget;
                  if (
                    !(nextTarget instanceof Node) ||
                    !event.currentTarget.contains(nextTarget)
                  ) {
                    setActiveAutocomplete(null);
                  }
                }}
              >
                <label>Menu master</label>
                <input
                  type="search"
                  autoComplete="off"
                  placeholder="Type or select a menu master"
                  aria-label="Search menu master"
                  aria-autocomplete="list"
                  aria-expanded={activeAutocomplete === "menu-master"}
                  aria-controls="recipe-menu-master-options"
                  value={menuMasterValue}
                  disabled={Boolean(edit.id)}
                  onFocus={() => setActiveAutocomplete("menu-master")}
                  onChange={(event) => {
                    const value = event.target.value;
                    const query = normalizeAutocomplete(value);
                    const menu = menuMasterOptions.find((item) =>
                      [
                        item.code,
                        item.name,
                        `${item.code} ${item.name}`,
                      ].some(
                        (candidate) =>
                          normalizeAutocomplete(candidate) === query,
                      ),
                    );
                    setMenuMasterSearch(menu ? null : value);
                    setActiveAutocomplete(menu ? null : "menu-master");
                    setEdit({
                      ...edit,
                      menuMasterId: menu?.id ?? "",
                      code: menu?.code ?? "",
                      name: menu?.name ?? "",
                    });
                  }}
                />
                {activeAutocomplete === "menu-master" && (
                  <div
                    id="recipe-menu-master-options"
                    className="purchase-item-suggestions"
                    role="listbox"
                    aria-label="Matching menu masters"
                  >
                    {matchingMenuMasters.length > 0 ? (
                      matchingMenuMasters.slice(0, 30).map((menu) => (
                        <button
                          key={menu.id}
                          type="button"
                          role="option"
                          aria-selected={menu.id === edit.menuMasterId}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            setMenuMasterSearch(null);
                            setActiveAutocomplete(null);
                            setEdit({
                              ...edit,
                              menuMasterId: menu.id,
                              code: menu.code,
                              name: menu.name,
                            });
                          }}
                        >
                          <strong>{menu.code}</strong>
                          <span>{menu.name}</span>
                        </button>
                      ))
                    ) : (
                      <p>No matching menu masters found</p>
                    )}
                  </div>
                )}
              </div>
            )}
            {edit.kind === "menu" && (
              <div>
                <label>Code</label>
                <input value={edit.code} readOnly />
              </div>
            )}
            <div>
              <label>Name</label>
              <input
                value={edit.name}
                readOnly={
                  edit.kind === "menu" ||
                  Boolean(editingBatchId) ||
                  cloningBatch
                }
                list={
                  edit.kind === "sub" ? "component-recipe-names" : undefined
                }
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
              />
              {edit.kind === "sub" && (
                <datalist id="component-recipe-names">
                  {state.recipes
                    .filter((recipe) => recipe.kind === "sub")
                    .map((recipe) => (
                      <option key={recipe.id} value={recipe.name} />
                    ))}
                </datalist>
              )}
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
                  setItemSearch((current) => {
                    const next = { ...current };
                    delete next[line.id];
                    return next;
                  });
                  setActiveAutocomplete((current) =>
                    current === line.id ? null : current,
                  );
                  setEdit({ ...edit, lines });
                }}
              >
                <option value="item">Item</option>
                <option value="recipe">Component recipe</option>
              </select>
              {line.source === "item" ? (
                (() => {
                  const selectedItem = state.items.find(
                    (item) => item.id === line.refId,
                  );
                  const searchText =
                    itemSearch[line.id] ?? selectedItem?.name ?? "";
                  const query = normalizeAutocomplete(searchText);
                  const matchingItems = state.items.filter((item) =>
                    query
                      ? normalizeAutocomplete(`${item.code} ${item.name}`).includes(
                          query,
                        )
                      : true,
                  );
                  const suggestionsId = `recipe-item-options-${line.id}`;

                  return (
                    <div
                      className="recipe-autocomplete"
                      onBlur={(event) => {
                        const nextTarget = event.relatedTarget;
                        if (
                          !(nextTarget instanceof Node) ||
                          !event.currentTarget.contains(nextTarget)
                        ) {
                          setActiveAutocomplete(null);
                        }
                      }}
                    >
                      <input
                        type="search"
                        autoComplete="off"
                        placeholder="Type or select an item"
                        aria-label={`Search item for recipe line ${idx + 1}`}
                        aria-autocomplete="list"
                        aria-expanded={activeAutocomplete === line.id}
                        aria-controls={suggestionsId}
                        value={searchText}
                        onFocus={() => setActiveAutocomplete(line.id)}
                        onChange={(event) => {
                          const value = event.target.value;
                          const normalizedValue =
                            normalizeAutocomplete(value);
                          const item = state.items.find((candidate) =>
                            [
                              candidate.code,
                              candidate.name,
                              `${candidate.code} ${candidate.name}`,
                            ].some(
                              (candidateValue) =>
                                normalizeAutocomplete(candidateValue) ===
                                normalizedValue,
                            ),
                          );

                          if (item) {
                            setItemSearch((current) => {
                              const next = { ...current };
                              delete next[line.id];
                              return next;
                            });
                            setActiveAutocomplete(null);
                          } else {
                            setItemSearch((current) => ({
                              ...current,
                              [line.id]: value,
                            }));
                            setActiveAutocomplete(line.id);
                          }

                          const lines = [...edit.lines];
                          lines[idx] = { ...line, refId: item?.id ?? "" };
                          setEdit({ ...edit, lines });
                        }}
                      />
                      {activeAutocomplete === line.id && (
                        <div
                          id={suggestionsId}
                          className="purchase-item-suggestions"
                          role="listbox"
                          aria-label="Matching items"
                        >
                          {matchingItems.length > 0 ? (
                            matchingItems.slice(0, 30).map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                role="option"
                                aria-selected={item.id === line.refId}
                                onMouseDown={(event) =>
                                  event.preventDefault()
                                }
                                onClick={() => {
                                  setItemSearch((current) => {
                                    const next = { ...current };
                                    delete next[line.id];
                                    return next;
                                  });
                                  setActiveAutocomplete(null);
                                  const lines = [...edit.lines];
                                  lines[idx] = { ...line, refId: item.id };
                                  setEdit({ ...edit, lines });
                                }}
                              >
                                <strong>{item.code}</strong>
                                <span>{item.name}</span>
                              </button>
                            ))
                          ) : (
                            <p>No matching items found</p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : (
                <select
                  value={line.refId}
                  onChange={(e) => {
                    const lines = [...edit.lines];
                    lines[idx] = { ...line, refId: e.target.value };
                    setEdit({ ...edit, lines });
                  }}
                >
                  <option value="">Select component recipe</option>
                  {state.recipes
                    .filter((recipe) => recipe.id !== edit.id)
                    .map((recipe) => (
                      <option key={recipe.id} value={recipe.id}>
                        {recipe.name}
                      </option>
                    ))}
                </select>
              )}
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
                onClick={() => {
                  setItemSearch((current) => {
                    const next = { ...current };
                    delete next[line.id];
                    return next;
                  });
                  setActiveAutocomplete((current) =>
                    current === line.id ? null : current,
                  );
                  setEdit({
                    ...edit,
                    lines: edit.lines.filter((l) => l.id !== line.id),
                  });
                }}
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
            <button
              className="btn ghost"
              onClick={() => {
                setEdit(null);
                setEditingBatchId(null);
                setMenuMasterSearch(null);
                setItemSearch({});
                setActiveAutocomplete(null);
              }}
            >
              Cancel
            </button>
            <button className="btn" onClick={() => persist(edit)}>
              {editingBatchId
                ? "Save batch changes"
                : matchingComponent
                  ? "Save new batch"
                  : "Save recipe"}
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
