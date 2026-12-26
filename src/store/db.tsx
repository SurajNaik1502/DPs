import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { seedState } from "../data/seed";
import {
  SESSION_KEY,
  STORAGE_KEY,
  type AppState,
  type Role,
  type User,
  type Purchase,
} from "../types";

const API_BASE = (
  import.meta.env.VITE_API_URL ||
  (import.meta.env.DEV ? "http://localhost:3001" : "")
).replace(/\/$/, "");

export function uid(prefix: string) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36)}`;
}

async function fetchStateFromApi(): Promise<AppState | null> {
  try {
    const response = await fetch(`${API_BASE}/api/state`);
    if (!response.ok) return null;

    const data = (await response.json()) as Partial<AppState>;
    if (!data?.items || !data?.users || !data?.units) return null;

    const normalized: AppState = {
      users: data.users ?? [],
      units: data.units ?? [],
      conversions: (data.conversions ?? []).map((c) => ({
        ...c,
        factor: Number(c.factor ?? 0),
      })),
      items: (data.items ?? []).map((item) => ({
        ...item,
        minStock: Number(item.minStock ?? 0),
      })),
      purchases: (data.purchases ?? []).map((purchase) => {
        const rawDate = String(purchase.date ?? "");
        const date =
          /^\d{4}-\d{2}-\d{2}$/.test(rawDate) || !rawDate
            ? rawDate
            : new Date(rawDate).toISOString().slice(0, 10);
        return {
          ...purchase,
          date,
          qty: Number(purchase.qty ?? 0),
          rate: Number(purchase.rate ?? 0),
          taxPct: Number(purchase.taxPct ?? 0),
          freight: Number(purchase.freight ?? 0),
        };
      }),
      recipes: (data.recipes ?? []).map((recipe) => ({
        ...recipe,
        yieldQty: Number(recipe.yieldQty ?? 0),
        sellingPrice:
          recipe.sellingPrice == null ? undefined : Number(recipe.sellingPrice),
      })),
      menu: (data.menu ?? []).map((menuItem) => ({
        ...menuItem,
        sellingPrice: Number(menuItem.sellingPrice ?? 0),
        portionQty: Number(menuItem.portionQty ?? 0),
      })),
    };

    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
    return normalized;
  } catch {
    return null;
  }
}

function loadState(): AppState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppState;
      if (parsed?.items?.length && parsed?.users?.length) return parsed;
    }
  } catch {
    /* ignore */
  }

  const seeded = seedState();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(seeded));
  return seeded;
}

function loadSession(users: User[]): User | null {
  const id = sessionStorage.getItem(SESSION_KEY);
  return users.find((u) => u.id === id) ?? null;
}

export async function saveItemToDb(item: {
  id?: string;
  code: string;
  name: string;
  kind: string;
  category: string;
  baseUnitId: string;
  purchaseUnitId: string;
  minStock: number;
  active: boolean;
}) {
  const isUpdate = Boolean(item.id);
  const url = isUpdate
    ? `${API_BASE}/api/items/${item.id}`
    : `${API_BASE}/api/items`;
  const method = isUpdate ? "PUT" : "POST";

  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(item),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to save item");
  }

  return response.json();
}

export async function savePurchaseToDb(purchase: {
  id?: string;
  batchNo: string;
  date: string;
  supplier: string;
  itemId: string;
  qty: number;
  unitId: string;
  rate: number;
  taxPct: number;
  freight: number;
  createdBy: string;
}) {
  const isUpdate = Boolean(purchase.id);
  const response = await fetch(
    isUpdate
      ? `${API_BASE}/api/purchases/${purchase.id}`
      : `${API_BASE}/api/purchases`,
    {
      method: isUpdate ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(purchase),
    },
  );

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to save purchase");
  }

  return response.json();
}

export async function deletePurchaseFromDb(id: string) {
  const response = await fetch(
    `${API_BASE}/api/purchases/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to delete purchase");
  }
  return response.json();
}

export async function saveRecipeToDb(recipe: {
  id?: string;
  code: string;
  name: string;
  kind: "sub" | "menu";
  menuMasterId?: string;
  yieldQty: number;
  yieldUnitId: string;
  notes: string;
  prepDate?: string;
  batchCost?: number;
  costPerKg?: number;
  lines: Array<{
    id: string;
    source: "item" | "recipe";
    refId: string;
    qty: number;
    unitId: string;
  }>;
}) {
  const isUpdate = Boolean(recipe.id);
  const response = await fetch(
    isUpdate
      ? `${API_BASE}/api/recipes/${encodeURIComponent(recipe.id!)}`
      : `${API_BASE}/api/recipes`,
    {
      method: isUpdate ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(recipe),
    },
  );

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to save recipe");
  }

  return response.json();
}

export async function saveRecipeBatchToDb(
  code: string,
  batchId: string,
  batch: {
    prepDate: string;
    yieldQty: number;
    yieldUnitId: string;
    batchCost?: number;
    costPerKg?: number;
    lines: Array<{
      id: string;
      source: "item" | "recipe";
      refId: string;
      qty: number;
      unitId: string;
    }>;
  },
) {
  const response = await fetch(
    `${API_BASE}/api/recipes/${encodeURIComponent(code)}/batches/${encodeURIComponent(batchId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(batch),
    },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to update batch");
  }
  return response.json();
}

export async function deleteRecipeFromDb(code: string) {
  const response = await fetch(
    `${API_BASE}/api/recipes/${encodeURIComponent(code)}`,
    { method: "DELETE" },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to delete recipe");
  }
  return response.json();
}

export async function deleteRecipeBatchFromDb(code: string, batchId: string) {
  const response = await fetch(
    `${API_BASE}/api/recipes/${encodeURIComponent(code)}/batches/${encodeURIComponent(batchId)}`,
    { method: "DELETE" },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to delete batch");
  }
  return response.json();
}

export async function saveMenuToDb(menu: {
  id?: string;
  code: string;
  name: string;
  recipeId: string;
  portionQty: number;
  portionUnitId: string;
  sellingPrice: number;
  active: boolean;
}) {
  const isUpdate = Boolean(menu.id);
  const response = await fetch(
    isUpdate
      ? `${API_BASE}/api/menu/${encodeURIComponent(menu.id!)}`
      : `${API_BASE}/api/menu`,
    {
      method: isUpdate ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(menu),
    },
  );

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to save menu item");
  }
  return response.json();
}

export async function importMenusToDb(
  menus: Array<{
    name: string;
    portionQty: number;
    portionUnitId: string;
    sellingPrice: number;
  }>,
) {
  const response = await fetch(`${API_BASE}/api/menu/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ menus }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to import menu items");
  }
  return response.json() as Promise<{ imported: number; menus: unknown[] }>;
}

export async function deleteMenuFromDb(code: string) {
  const response = await fetch(
    `${API_BASE}/api/menu/${encodeURIComponent(code)}`,
    { method: "DELETE" },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to delete menu item");
  }
  return response.json();
}

export async function importPurchasesToDb(
  purchases: Array<{
    batchNo: string;
    date: string;
    supplier: string;
    itemId: string;
    itemCode?: string;
    itemName?: string;
    qty: number;
    unitId: string;
    rate: number;
    taxPct: number;
    freight: number;
    createdBy: string;
  }>,
) {
  const response = await fetch(`${API_BASE}/api/purchases/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ purchases }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to import purchases");
  }

  return response.json() as Promise<{
    imported: number;
    purchases: Purchase[];
  }>;
}

export async function importItemsToDb(
  items: Array<{
    itemCode: string;
    itemDesc: string;
    category: string;
    baseUnit: string;
    isActive: boolean;
  }>,
) {
  const response = await fetch(`${API_BASE}/api/items/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to import items");
  }

  return response.json() as Promise<{ imported: number; items: unknown[] }>;
}

export async function importRecipesToDb(
  recipes: Array<{
    recipeName: string;
    totalQuantity: number;
    prepDate: string;
    ingredients: Array<{ itemName: string; quantity: number }>;
  }>,
) {
  const response = await fetch(`${API_BASE}/api/recipes/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipes }),
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to import recipes");
  }

  return response.json() as Promise<{ imported: number; recipes: unknown[] }>;
}

export async function saveConversionToDb(conversion: {
  id?: string;
  fromUnitId: string;
  toUnitId: string;
  factor: number;
  itemId?: string;
  notes?: string;
}) {
  const isUpdate = Boolean(conversion.id);
  const response = await fetch(
    isUpdate
      ? `${API_BASE}/api/conversions/${encodeURIComponent(conversion.id!)}`
      : `${API_BASE}/api/conversions`,
    {
      method: isUpdate ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(conversion),
    },
  );

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to save unit conversion");
  }
  return response.json();
}

export async function deleteConversionFromDb(id: string) {
  const response = await fetch(
    `${API_BASE}/api/conversions/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to delete unit conversion");
  }
  return response.json();
}

export async function deleteItemFromDb(code: string) {
  const response = await fetch(
    `${API_BASE}/api/items/${encodeURIComponent(code)}`,
    {
      method: "DELETE",
    },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to delete item");
  }
  return response.json();
}

export async function saveUnitToDb(unit: {
  id?: string;
  code: string;
  name: string;
  kind: "weight" | "volume" | "count";
  isBase: boolean;
}) {
  const isUpdate = Boolean(unit.id);
  const response = await fetch(
    isUpdate
      ? `${API_BASE}/api/units/${encodeURIComponent(unit.id!)}`
      : `${API_BASE}/api/units`,
    {
      method: isUpdate ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(unit),
    },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to save unit");
  }
  return response.json();
}

export async function deleteUnitFromDb(code: string) {
  const response = await fetch(
    `${API_BASE}/api/units/${encodeURIComponent(code)}`,
    { method: "DELETE" },
  );
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || "Failed to delete unit");
  }
  return response.json();
}

interface Store {
  state: AppState;
  user: User | null;
  login: (username: string, password: string) => string | null;
  logout: () => void;
  save: (next: AppState) => void;
  refreshFromDb: () => Promise<void>;
  can: (action: "masters" | "purchase" | "recipes" | "reports") => boolean;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(() => seedState());
  const [user, setUser] = useState<User | null>(() =>
    loadSession(seedState().users),
  );

  useEffect(() => {
    let ignore = false;

    const hydrate = async () => {
      const fromApi = await fetchStateFromApi();
      if (ignore) return;

      if (fromApi) {
        setState(fromApi);
        setUser(loadSession(fromApi.users));
        return;
      }

      const cached = loadState();
      setState(cached);
      setUser(loadSession(cached.users));
    };

    hydrate();
    return () => {
      ignore = true;
    };
  }, []);

  const refreshFromDb = async () => {
    const fromApi = await fetchStateFromApi();
    if (fromApi) {
      setState(fromApi);
      setUser(loadSession(fromApi.users));
    }
  };

  const save = (next: AppState) => {
    setState(next);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  };

  const value = useMemo<Store>(
    () => ({
      state,
      user,
      login: (username, password) => {
        const found = state.users.find(
          (u) =>
            u.username.toLowerCase() === username.trim().toLowerCase() &&
            u.password === password,
        );
        if (!found) return "Invalid username or password.";
        sessionStorage.setItem(SESSION_KEY, found.id);
        setUser(found);
        return null;
      },
      logout: () => {
        sessionStorage.removeItem(SESSION_KEY);
        setUser(null);
      },
      save,
      refreshFromDb,
      can: (action) => {
        if (!user) return false;
        const map: Record<Role, Set<string>> = {
          admin: new Set(["masters", "purchase", "recipes", "reports"]),
          kitchen: new Set(["recipes", "reports", "masters"]),
          purchase: new Set(["purchase", "masters", "reports"]),
        };
        return map[user.role].has(action);
      },
    }),
    [state, user],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("Store missing");
  return ctx;
}
