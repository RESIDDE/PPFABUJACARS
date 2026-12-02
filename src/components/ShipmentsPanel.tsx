import { useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm, useFieldArray, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { format, differenceInCalendarDays } from "date-fns";
import {
  Plus, Pencil, Trash2, Search, Printer, Plane, Ship, Truck, Package, PackageCheck,
  Clock, ChevronDown, ChevronUp, Globe, ArrowRight, CheckCircle2, AlertTriangle,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CurrencyInput } from "@/components/ui/currency-input";
import { formatCurrency, formatDateTime, cn } from "@/lib/utils";
import { printElement } from "@/lib/print";

// ─── Types ──────────────────────────────────────────────────────────────────

type ShipmentItem = { material: string; quantity: number; unit: string; unit_price: number; amount: number };

type Country = { id: string; name: string; created_at: string };

type Shipment = {
  id: string;
  country_id: string;
  reference_no: string | null;
  shipped_by: string;
  carrier: string | null;
  shipping_method: string | null;
  shipped_at: string;
  arrived_at: string | null;
  received_by: string | null;
  items: ShipmentItem[];
  materials_cost: number;
  shipping_cost: number;
  customs_cost: number;
  other_cost: number;
  total_cost: number;
  notes: string | null;
};

type MonthGroup = { key: string; label: string; shipments: Shipment[]; total: number };

const UNITS = ["Rolls", "Metres", "Sq ft", "Boxes", "Pieces", "Litres", "Kg"];

const METHODS: Record<string, { label: string; icon: typeof Plane }> = {
  air: { label: "Air freight", icon: Plane },
  sea: { label: "Sea freight", icon: Ship },
  road: { label: "Road / Courier", icon: Truck },
};

const FLAGS: Record<string, string> = {
  india: "🇮🇳", nigeria: "🇳🇬", china: "🇨🇳", "united states": "🇺🇸", usa: "🇺🇸",
  "united kingdom": "🇬🇧", uk: "🇬🇧", "united arab emirates": "🇦🇪", uae: "🇦🇪", dubai: "🇦🇪",
  germany: "🇩🇪", turkey: "🇹🇷", "south korea": "🇰🇷", korea: "🇰🇷", japan: "🇯🇵",
  ghana: "🇬🇭", "south africa": "🇿🇦", taiwan: "🇹🇼", italy: "🇮🇹", france: "🇫🇷",
};
const flagFor = (name: string) => FLAGS[name.trim().toLowerCase()] ?? "🌍";

const methodInfo = (m: string | null) => (m && METHODS[m]) || { label: "Shipment", icon: Package };

const toLocalInput = (iso: string) => format(new Date(iso), "yyyy-MM-dd'T'HH:mm");

const transitDays = (s: Shipment) =>
  Math.max(0, differenceInCalendarDays(s.arrived_at ? new Date(s.arrived_at) : new Date(), new Date(s.shipped_at)));

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function normalizeItems(raw: unknown): ShipmentItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((i: any) => ({
    material: String(i?.material ?? ""),
    quantity: Number(i?.quantity) || 0,
    unit: String(i?.unit ?? ""),
    unit_price: Number(i?.unit_price) || 0,
    amount: Number(i?.amount) || 0,
  }));
}

function isMissingTable(error: { code?: string; message?: string }) {
  return error.code === "42P01" || error.code === "PGRST205" || /does not exist|could not find the table/i.test(error.message ?? "");
}

// ─── Form schema ────────────────────────────────────────────────────────────

const schema = z.object({
  reference_no: z.string().optional(),
  shipped_by: z.string().trim().min(1, "Enter who shipped it"),
  carrier: z.string().optional(),
  shipping_method: z.string().optional(),
  shipped_at: z.string().min(1, "Ship date is required"),
  arrived_at: z.string().optional(),
  received_by: z.string().optional(),
  items: z.array(z.object({
    material: z.string().trim().min(1, "Material is required"),
    quantity: z.coerce.number().positive("Must be more than 0"),
    unit: z.string().optional(),
    unit_price: z.coerce.number().min(0, "Can't be negative"),
  })).min(1, "Add at least one material"),
  shipping_cost: z.coerce.number().min(0).default(0),
  customs_cost: z.coerce.number().min(0).default(0),
  other_cost: z.coerce.number().min(0).default(0),
  notes: z.string().optional(),
}).refine((d) => !d.arrived_at || new Date(d.arrived_at) >= new Date(d.shipped_at), {
  message: "Arrival can't be before the ship date",
  path: ["arrived_at"],
});

type FormData = z.infer<typeof schema>;

const emptyForm = (): FormData => ({
  reference_no: "",
  shipped_by: "",
  carrier: "",
  shipping_method: undefined,
  shipped_at: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
  arrived_at: "",
  received_by: "",
  items: [{ material: "", quantity: 1, unit: "Rolls", unit_price: 0 }],
  shipping_cost: 0,
  customs_cost: 0,
  other_cost: 0,
  notes: "",
});

// ─── Component ──────────────────────────────────────────────────────────────

export default function ShipmentsPanel() {
  const qc = useQueryClient();
  const reportRef = useRef<HTMLDivElement>(null);

  const [selectedCountryId, setSelectedCountryId] = useState<string | null>(null);
  const [addCountryOpen, setAddCountryOpen] = useState(false);
  const [newCountryName, setNewCountryName] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [monthFilter, setMonthFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  // ── Data ──
  const countriesQuery = useQuery({
    queryKey: ["shipment-countries"],
    queryFn: async (): Promise<Country[]> => {
      const { data, error } = await supabase.from("shipment_countries").select("*").order("name");
      if (error) throw error;
      return (data ?? []) as Country[];
    },
    retry: false,
  });

  const shipmentsQuery = useQuery({
    queryKey: ["shipments"],
    queryFn: async (): Promise<Shipment[]> => {
      const { data, error } = await supabase.from("material_shipments").select("*").order("shipped_at", { ascending: false });
      if (error) throw error;
      return (data ?? []).map((s: any) => ({ ...s, items: normalizeItems(s.items) })) as Shipment[];
    },
    retry: false,
  });

  const countries = countriesQuery.data ?? [];
  const shipments = shipmentsQuery.data ?? [];
  const loadError = (countriesQuery.error ?? shipmentsQuery.error) as { code?: string; message?: string } | null;

  const country = countries.find((c) => c.id === selectedCountryId) ?? countries[0] ?? null;

  const perCountry = useMemo(() => {
    const map: Record<string, { count: number; total: number }> = {};
    shipments.forEach((s) => {
      map[s.country_id] ??= { count: 0, total: 0 };
      map[s.country_id].count += 1;
      map[s.country_id].total += Number(s.total_cost) || 0;
    });
    return map;
  }, [shipments]);

  const countryShipments = useMemo(
    () => (country ? shipments.filter((s) => s.country_id === country.id) : []),
    [shipments, country],
  );

  const monthOptions = useMemo(() => {
    const keys = Array.from(new Set(countryShipments.map((s) => format(new Date(s.shipped_at), "yyyy-MM"))));
    return keys.sort().reverse().map((k) => ({ key: k, label: format(new Date(`${k}-01T00:00:00`), "MMMM yyyy") }));
  }, [countryShipments]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return countryShipments.filter((s) => {
      if (monthFilter !== "all" && format(new Date(s.shipped_at), "yyyy-MM") !== monthFilter) return false;
      if (statusFilter === "arrived" && !s.arrived_at) return false;
      if (statusFilter === "in_transit" && s.arrived_at) return false;
      if (!q) return true;
      return [s.reference_no, s.shipped_by, s.carrier, s.received_by, s.notes, ...s.items.map((i) => i.material)]
        .some((v) => v?.toLowerCase().includes(q));
    });
  }, [countryShipments, monthFilter, statusFilter, search]);

  const groups = useMemo<MonthGroup[]>(() => {
    const map = new Map<string, MonthGroup>();
    filtered.forEach((s) => {
      const d = new Date(s.shipped_at);
      const key = format(d, "yyyy-MM");
      if (!map.has(key)) map.set(key, { key, label: format(d, "MMMM yyyy"), shipments: [], total: 0 });
      const g = map.get(key)!;
      g.shipments.push(s);
      g.total += Number(s.total_cost) || 0;
    });
    return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
  }, [filtered]);

  const stats = useMemo(() => {
    let total = 0, materials = 0, logistics = 0, arrived = 0, transitSum = 0;
    filtered.forEach((s) => {
      total += Number(s.total_cost) || 0;
      materials += Number(s.materials_cost) || 0;
      logistics += (Number(s.shipping_cost) || 0) + (Number(s.customs_cost) || 0) + (Number(s.other_cost) || 0);
      if (s.arrived_at) { arrived += 1; transitSum += transitDays(s); }
    });
    return {
      total, materials, logistics, arrived,
      count: filtered.length,
      inTransit: filtered.length - arrived,
      avgTransit: arrived ? transitSum / arrived : null,
    };
  }, [filtered]);

  const filtersActive = monthFilter !== "all" || statusFilter !== "all" || !!search.trim();

  // ── Mutations ──
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ["shipments"] });
    qc.invalidateQueries({ queryKey: ["shipment-countries"] });
    qc.invalidateQueries({ queryKey: ["reports-shipments"] });
  };

  const addCountry = useMutation({
    mutationFn: async (name: string) => {
      const { data, error } = await supabase.from("shipment_countries").insert({ name }).select().single();
      if (error) throw error;
      return data as Country;
    },
    onSuccess: (c) => {
      toast.success(`${c.name} added`);
      invalidate();
      selectCountry(c.id);
      setAddCountryOpen(false);
      setNewCountryName("");
    },
    onError: (e: any) => toast.error(e.code === "23505" ? "That country is already in the list" : e.message),
  });

  const deleteCountry = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("shipment_countries").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Country removed"); setSelectedCountryId(null); invalidate(); },
    onError: (e: any) => toast.error(e.code === "23503" ? "Delete this country's shipments first" : e.message),
  });

  const saveShipment = useMutation({
    mutationFn: async (d: FormData) => {
      if (!country) throw new Error("Select a country first");
      const items: ShipmentItem[] = d.items.map((i) => ({
        material: i.material.trim(),
        quantity: Number(i.quantity),
        unit: i.unit ?? "",
        unit_price: Number(i.unit_price),
        amount: Number(i.quantity) * Number(i.unit_price),
      }));
      const materials_cost = items.reduce((sum, i) => sum + i.amount, 0);
      const shipping_cost = Number(d.shipping_cost) || 0;
      const customs_cost = Number(d.customs_cost) || 0;
      const other_cost = Number(d.other_cost) || 0;
      const payload = {
        country_id: editingId ? shipments.find((s) => s.id === editingId)?.country_id ?? country.id : country.id,
        reference_no: d.reference_no?.trim() || null,
        shipped_by: d.shipped_by.trim(),
        carrier: d.carrier?.trim() || null,
        shipping_method: d.shipping_method || null,
        shipped_at: new Date(d.shipped_at).toISOString(),
        arrived_at: d.arrived_at ? new Date(d.arrived_at).toISOString() : null,
        received_by: d.received_by?.trim() || null,
        items,
        materials_cost,
        shipping_cost,
        customs_cost,
        other_cost,
        total_cost: materials_cost + shipping_cost + customs_cost + other_cost,
        notes: d.notes?.trim() || null,
      };
      const { error } = editingId
        ? await supabase.from("material_shipments").update(payload).eq("id", editingId)
        : await supabase.from("material_shipments").insert(payload);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success(editingId ? "Shipment updated" : "Shipment added");
      invalidate();
      setDialogOpen(false);
      setEditingId(null);
    },
    onError: (e: any) => toast.error(e.message),
  });

  const deleteShipment = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("material_shipments").delete().eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Shipment deleted"); invalidate(); },
    onError: (e: any) => toast.error(e.message),
  });

  const markArrived = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("material_shipments").update({ arrived_at: new Date().toISOString() }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Marked as arrived"); invalidate(); },
    onError: (e: any) => toast.error(e.message),
  });

  // ── Form ──
  const { register, handleSubmit, reset, control, watch, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: emptyForm(),
  });
  const { fields, append, remove } = useFieldArray({ control, name: "items" });

  const watchedItems = watch("items") ?? [];
  const formMaterials = watchedItems.reduce((sum, i) => sum + (Number(i?.quantity) || 0) * (Number(i?.unit_price) || 0), 0);
  const formTotal = formMaterials + (Number(watch("shipping_cost")) || 0) + (Number(watch("customs_cost")) || 0) + (Number(watch("other_cost")) || 0);

  const selectCountry = (id: string) => {
    setSelectedCountryId(id);
    setMonthFilter("all");
    setStatusFilter("all");
    setSearch("");
  };

  const openAdd = () => {
    reset(emptyForm());
    setEditingId(null);
    setDialogOpen(true);
  };

  const openEdit = (s: Shipment) => {
    reset({
      reference_no: s.reference_no ?? "",
      shipped_by: s.shipped_by,
      carrier: s.carrier ?? "",
      shipping_method: s.shipping_method ?? undefined,
      shipped_at: toLocalInput(s.shipped_at),
      arrived_at: s.arrived_at ? toLocalInput(s.arrived_at) : "",
      received_by: s.received_by ?? "",
      items: s.items.length
        ? s.items.map((i) => ({ material: i.material, quantity: i.quantity, unit: i.unit, unit_price: i.unit_price }))
        : [{ material: "", quantity: 1, unit: "Rolls", unit_price: 0 }],
      shipping_cost: Number(s.shipping_cost) || 0,
      customs_cost: Number(s.customs_cost) || 0,
      other_cost: Number(s.other_cost) || 0,
      notes: s.notes ?? "",
    });
    setEditingId(s.id);
    setDialogOpen(true);
  };

  const scopeLabel = [
    monthFilter === "all" ? "All months" : monthOptions.find((m) => m.key === monthFilter)?.label,
    statusFilter === "arrived" ? "Arrived only" : statusFilter === "in_transit" ? "In transit only" : null,
    search.trim() ? `Search: "${search.trim()}"` : null,
  ].filter(Boolean).join(" · ");

  // ── Render ──
  if (loadError) {
    return (
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardContent className="p-6 flex gap-4">
          <AlertTriangle className="h-6 w-6 text-amber-500 shrink-0" />
          <div className="space-y-1">
            <p className="font-semibold">
              {isMissingTable(loadError) ? "Shipments aren't set up in the database yet" : "Couldn't load shipments"}
            </p>
            <p className="text-sm text-muted-foreground">
              {isMissingTable(loadError)
                ? <>Open Supabase → SQL Editor, paste the contents of <code className="font-mono">add-shipments.sql</code> from the project folder, and run it. Then reload this page.</>
                : loadError.message}
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const isLoading = countriesQuery.isLoading || shipmentsQuery.isLoading;

  return (
    <div className="space-y-6">
      {/* ── Country tabs ── */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {isLoading && [...Array(2)].map((_, i) => <div key={i} className="h-14 w-40 rounded-xl shimmer shrink-0" />)}
        {countries.map((c) => {
          const active = country?.id === c.id;
          const info = perCountry[c.id];
          return (
            <button
              key={c.id}
              onClick={() => selectCountry(c.id)}
              className={cn(
                "shrink-0 flex items-center gap-3 rounded-xl border px-4 py-2.5 text-left transition-colors",
                active ? "border-primary bg-primary/10 shadow-sm" : "border-border bg-card hover:border-primary/40",
              )}
            >
              <span className="text-2xl leading-none">{flagFor(c.name)}</span>
              <span>
                <span className={cn("block text-sm font-semibold", active && "text-primary")}>{c.name}</span>
                <span className="block text-[11px] text-muted-foreground">
                  {plural(info?.count ?? 0, "shipment")} · {formatCurrency(info?.total ?? 0)}
                </span>
              </span>
            </button>
          );
        })}
        {!isLoading && (
          <button
            onClick={() => setAddCountryOpen(true)}
            title="Add a country of shipment"
            className="shrink-0 flex items-center gap-2 rounded-xl border border-dashed border-border px-4 py-2.5 h-[58px] text-sm text-muted-foreground hover:border-primary/50 hover:text-primary transition-colors"
          >
            <Plus className="h-4 w-4" /> Add country
          </button>
        )}
      </div>

      {!isLoading && !country && (
        <div className="text-center py-16 text-muted-foreground">
          <Globe className="h-12 w-12 mx-auto mb-3 opacity-20" />
          <p className="font-medium">No countries yet</p>
          <p className="text-sm mt-1">Add the countries you ship PPF materials from</p>
        </div>
      )}

      {country && (
        <>
          {/* ── Country header ── */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <span className="text-4xl leading-none">{flagFor(country.name)}</span>
              <div>
                <h2 className="text-xl font-bold flex items-center gap-2">
                  Shipments from {country.name}
                  {(perCountry[country.id]?.count ?? 0) === 0 && (
                    <button
                      onClick={() => { if (window.confirm(`Remove ${country.name} from the list?`)) deleteCountry.mutate(country.id); }}
                      className="p-1 rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      title="Remove this country"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </h2>
                <p className="text-sm text-muted-foreground">PPF materials shipped, their costs, and when they arrived</p>
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setReportOpen(true)} disabled={filtered.length === 0}>
                <Printer className="h-4 w-4 mr-2" /> Print report
              </Button>
              <Button onClick={openAdd}><Plus className="h-4 w-4 mr-2" /> Add shipment</Button>
            </div>
          </div>

          {/* ── KPIs ── */}
          <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
            <Kpi title={filtersActive ? "Total (filtered)" : "Total spent"} value={formatCurrency(stats.total)} sub={`${plural(stats.count, "shipment")}`} />
            <Kpi title="Materials cost" value={formatCurrency(stats.materials)} sub={`Freight, customs & other: ${formatCurrency(stats.logistics)}`} />
            <Kpi title="Arrived / In transit" value={`${stats.arrived} / ${stats.inTransit}`} sub={stats.inTransit ? `${plural(stats.inTransit, "shipment")} on the way` : "Nothing on the way"} />
            <Kpi title="Avg. transit time" value={stats.avgTransit === null ? "—" : `${stats.avgTransit.toFixed(1)} days`} sub="Ship date to arrival" />
          </div>

          {/* ── Filters ── */}
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Search material, reference, shipper..." className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <Select value={monthFilter} onValueChange={setMonthFilter}>
              <SelectTrigger className="w-[180px]"><SelectValue placeholder="Month" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All months</SelectItem>
                {monthOptions.map((m) => <SelectItem key={m.key} value={m.key}>{m.label}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[160px]"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="in_transit">In transit</SelectItem>
                <SelectItem value="arrived">Arrived</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* ── Monthly groups ── */}
          {isLoading ? (
            <div className="space-y-3">{[...Array(3)].map((_, i) => <div key={i} className="h-32 rounded-xl shimmer" />)}</div>
          ) : groups.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground">
              <Package className="h-12 w-12 mx-auto mb-3 opacity-20" />
              <p className="font-medium">{countryShipments.length ? "No shipments match these filters" : `No shipments from ${country.name} yet`}</p>
              {!countryShipments.length && <p className="text-sm mt-1">Click "Add shipment" to record the first one</p>}
            </div>
          ) : (
            <div className="space-y-8">
              {groups.map((g) => (
                <section key={g.key} className="space-y-3">
                  <div className="flex items-baseline justify-between border-b border-border/60 pb-2">
                    <h3 className="font-semibold">{g.label}</h3>
                    <p className="text-sm text-muted-foreground">
                      {plural(g.shipments.length, "shipment")} · <span className="font-semibold text-foreground">{formatCurrency(g.total)}</span>
                    </p>
                  </div>
                  <div className="space-y-3">
                    {g.shipments.map((s) => (
                      <ShipmentCard
                        key={s.id}
                        s={s}
                        open={!!expanded[s.id]}
                        onToggle={() => setExpanded((p) => ({ ...p, [s.id]: !p[s.id] }))}
                        onEdit={() => openEdit(s)}
                        onDelete={() => { if (window.confirm("Delete this shipment? This cannot be undone.")) deleteShipment.mutate(s.id); }}
                        onArrived={() => markArrived.mutate(s.id)}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </>
      )}

      {/* ── Add country dialog ── */}
      <Dialog open={addCountryOpen} onOpenChange={setAddCountryOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add country of shipment</DialogTitle></DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = newCountryName.trim();
              if (name) addCountry.mutate(name);
            }}
            className="space-y-4 pt-2"
          >
            <div className="space-y-2">
              <Label htmlFor="country-name">Country</Label>
              <Input id="country-name" autoFocus placeholder="e.g. China" value={newCountryName} onChange={(e) => setNewCountryName(e.target.value)} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setAddCountryOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={!newCountryName.trim() || addCountry.isPending}>
                {addCountry.isPending ? "Adding..." : "Add country"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ── Shipment form dialog ── */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editingId ? "Edit shipment" : `New shipment from ${country?.name ?? ""}`} {country && flagFor(country.name)}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit((d) => saveShipment.mutate(d))} className="space-y-5 pt-2">
            {/* Who & how */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="shipped_by">Shipped by *</Label>
                <Input id="shipped_by" placeholder="Supplier or person" {...register("shipped_by")} />
                {errors.shipped_by && <p className="text-xs text-destructive">{errors.shipped_by.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="reference_no">Reference / Waybill no.</Label>
                <Input id="reference_no" placeholder="e.g. AWB 123-4567" {...register("reference_no")} />
              </div>
              <div className="space-y-2">
                <Label>Shipping method</Label>
                <Controller
                  control={control}
                  name="shipping_method"
                  render={({ field }) => (
                    <Select value={field.value ?? ""} onValueChange={field.onChange}>
                      <SelectTrigger><SelectValue placeholder="Select method..." /></SelectTrigger>
                      <SelectContent>
                        {Object.entries(METHODS).map(([k, m]) => <SelectItem key={k} value={k}>{m.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="carrier">Carrier / Agent</Label>
                <Input id="carrier" placeholder="e.g. DHL, cargo agent" {...register("carrier")} />
              </div>
            </div>

            {/* When */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
              <div className="space-y-2">
                <Label htmlFor="shipped_at">Date & time shipped *</Label>
                <Input id="shipped_at" type="datetime-local" {...register("shipped_at")} />
                {errors.shipped_at && <p className="text-xs text-destructive">{errors.shipped_at.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="arrived_at">Date & time arrived</Label>
                <Input id="arrived_at" type="datetime-local" {...register("arrived_at")} />
                {errors.arrived_at
                  ? <p className="text-xs text-destructive">{errors.arrived_at.message}</p>
                  : <p className="text-[11px] text-muted-foreground">Leave empty while it's still in transit</p>}
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="received_by">Received by</Label>
                <Input id="received_by" placeholder="Who took delivery" {...register("received_by")} />
              </div>
            </div>

            {/* Materials */}
            <div className="space-y-3">
              <Label>Materials shipped *</Label>
              {fields.map((f, idx) => {
                const qty = Number(watchedItems[idx]?.quantity) || 0;
                const price = Number(watchedItems[idx]?.unit_price) || 0;
                return (
                  <div key={f.id} className="rounded-lg border border-border/60 p-3 space-y-3">
                    <div className="flex gap-2 items-start">
                      <div className="flex-1 space-y-1">
                        <Input placeholder="e.g. Gloss PPF roll 1.52m x 15m" {...register(`items.${idx}.material`)} />
                        {errors.items?.[idx]?.material && <p className="text-xs text-destructive">{errors.items[idx]?.material?.message}</p>}
                      </div>
                      {fields.length > 1 && (
                        <Button type="button" variant="ghost" size="icon" className="text-destructive hover:bg-destructive/10" onClick={() => remove(idx)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div className="space-y-1">
                        <Label className="text-xs">Quantity</Label>
                        <Input type="number" min="0" step="any" {...register(`items.${idx}.quantity`)} />
                        {errors.items?.[idx]?.quantity && <p className="text-xs text-destructive">{errors.items[idx]?.quantity?.message}</p>}
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Unit</Label>
                        <Controller
                          control={control}
                          name={`items.${idx}.unit`}
                          render={({ field }) => (
                            <Select value={field.value || "Rolls"} onValueChange={field.onChange}>
                              <SelectTrigger><SelectValue /></SelectTrigger>
                              <SelectContent>{UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
                            </Select>
                          )}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Unit price (₦)</Label>
                        <Controller
                          control={control}
                          name={`items.${idx}.unit_price`}
                          render={({ field }) => <CurrencyInput value={field.value} onChange={field.onChange} placeholder="0" />}
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-xs">Subtotal</Label>
                        <div className="flex h-10 items-center rounded-md border border-input bg-muted px-3 text-sm text-muted-foreground">
                          {formatCurrency(qty * price)}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
              <Button type="button" variant="outline" size="sm" onClick={() => append({ material: "", quantity: 1, unit: "Rolls", unit_price: 0 })}>
                <Plus className="h-4 w-4 mr-2" /> Add material
              </Button>
            </div>

            {/* Costs */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {([
                ["shipping_cost", "Freight / Shipping (₦)"],
                ["customs_cost", "Customs & Clearing (₦)"],
                ["other_cost", "Other charges (₦)"],
              ] as const).map(([name, label]) => (
                <div key={name} className="space-y-2">
                  <Label>{label}</Label>
                  <Controller
                    control={control}
                    name={name}
                    render={({ field }) => <CurrencyInput value={field.value} onChange={field.onChange} placeholder="0" />}
                  />
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <Label htmlFor="notes">Notes</Label>
              <Textarea id="notes" rows={2} placeholder="Condition on arrival, missing items, etc." {...register("notes")} />
            </div>

            <div className="flex items-center justify-between rounded-lg bg-primary/5 border border-primary/20 px-4 py-3">
              <div className="text-xs text-muted-foreground">
                Materials {formatCurrency(formMaterials)} + charges {formatCurrency(formTotal - formMaterials)}
              </div>
              <div className="text-right">
                <p className="text-xs text-muted-foreground">Shipment total</p>
                <p className="text-xl font-bold text-primary">{formatCurrency(formTotal)}</p>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={saveShipment.isPending}>
                {saveShipment.isPending ? "Saving..." : editingId ? "Update shipment" : "Save shipment"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ── Report preview ── */}
      <Dialog open={reportOpen} onOpenChange={setReportOpen}>
        <DialogContent className="max-w-4xl h-[90vh] flex flex-col p-0 overflow-hidden">
          <div className="flex items-center justify-between p-4 border-b bg-muted/30">
            <div>
              <DialogTitle>{country?.name} shipments report</DialogTitle>
              <p className="text-sm text-muted-foreground mt-1">{scopeLabel}</p>
            </div>
            <Button onClick={() => reportRef.current && printElement(reportRef.current, `Shipments from ${country?.name ?? ""}`)}>
              <Printer className="h-4 w-4 mr-2" /> Print / Save PDF
            </Button>
          </div>
          <div className="flex-1 overflow-y-auto p-6 bg-muted/10">
            {country && (
              <div ref={reportRef}>
                <ShipmentReport country={country} scope={scopeLabel} groups={groups} stats={stats} />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ─── Pieces ─────────────────────────────────────────────────────────────────

function Kpi({ title, value, sub }: { title: string; value: string; sub: string }) {
  return (
    <Card className="bg-card/50 backdrop-blur-sm border-border/50">
      <CardHeader className="pb-1 space-y-0">
        <CardTitle className="text-xs font-medium text-muted-foreground">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="text-xl font-bold">{value}</div>
        <p className="text-[11px] text-muted-foreground mt-1 truncate" title={sub}>{sub}</p>
      </CardContent>
    </Card>
  );
}

function StatusChip({ s }: { s: Shipment }) {
  const days = transitDays(s);
  return s.arrived_at ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 px-2 py-0.5 text-[11px] font-medium">
      <CheckCircle2 className="h-3 w-3" /> Arrived
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 px-2 py-0.5 text-[11px] font-medium">
      <Clock className="h-3 w-3" /> In transit · day {days}
    </span>
  );
}

function ShipmentCard({ s, open, onToggle, onEdit, onDelete, onArrived }: {
  s: Shipment; open: boolean; onToggle: () => void; onEdit: () => void; onDelete: () => void; onArrived: () => void;
}) {
  const m = methodInfo(s.shipping_method);
  const Icon = m.icon;
  const days = transitDays(s);
  const shown = s.items.slice(0, 3);
  const charges = (Number(s.shipping_cost) || 0) + (Number(s.customs_cost) || 0) + (Number(s.other_cost) || 0);

  return (
    <Card className="group hover:border-primary/30 transition-colors">
      <CardContent className="p-4 space-y-3">
        {/* Top row */}
        <div className="flex items-start gap-3">
          <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <Icon className="h-5 w-5 text-primary" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-semibold text-sm">{s.reference_no || "No reference"}</p>
              <StatusChip s={s} />
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              Shipped by <span className="font-medium text-foreground">{s.shipped_by}</span>
              {s.carrier && <> via {s.carrier}</>} · {m.label}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="font-bold text-destructive">{formatCurrency(Number(s.total_cost) || 0)}</p>
            <div className="flex justify-end gap-1 mt-1 opacity-60 group-hover:opacity-100 transition-opacity">
              <button onClick={onEdit} className="p-1.5 rounded hover:bg-muted" title="Edit"><Pencil className="h-3.5 w-3.5" /></button>
              <button onClick={onDelete} className="p-1.5 rounded hover:bg-destructive/10 hover:text-destructive" title="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          </div>
        </div>

        {/* Timeline */}
        <div className="flex items-center gap-2 rounded-lg bg-muted/30 border border-border/50 px-3 py-2 text-xs">
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Shipped</p>
            <p className="font-medium">{formatDateTime(s.shipped_at)}</p>
          </div>
          <div className="flex-1 flex items-center gap-1 text-muted-foreground px-1">
            <div className="h-px flex-1 bg-border" />
            <span className="whitespace-nowrap text-[10px]">{plural(days, "day")}</span>
            <ArrowRight className="h-3 w-3" />
          </div>
          <div className="min-w-0 text-right">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Arrived</p>
            {s.arrived_at ? (
              <p className="font-medium">{formatDateTime(s.arrived_at)}</p>
            ) : (
              <button onClick={onArrived} className="font-medium text-primary hover:underline inline-flex items-center gap-1">
                <PackageCheck className="h-3.5 w-3.5" /> Mark arrived
              </button>
            )}
          </div>
        </div>

        {/* Materials summary */}
        <div className="flex flex-wrap gap-1.5">
          {shown.map((i, idx) => (
            <span key={idx} className="rounded-md bg-muted px-2 py-0.5 text-[11px]">
              {i.material} <span className="text-muted-foreground">× {i.quantity} {i.unit}</span>
            </span>
          ))}
          {s.items.length > shown.length && (
            <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">+{s.items.length - shown.length} more</span>
          )}
        </div>

        <button onClick={onToggle} className="flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          {open ? "Hide details" : "Show full details"}
        </button>

        {open && (
          <div className="grid gap-4 md:grid-cols-[1fr_220px] border-t border-border/50 pt-3">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-muted-foreground border-b border-border/50">
                  <th className="text-left py-1 font-medium">Material</th>
                  <th className="text-right py-1 font-medium">Qty</th>
                  <th className="text-right py-1 font-medium">Unit price</th>
                  <th className="text-right py-1 font-medium">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/30">
                {s.items.map((i, idx) => (
                  <tr key={idx}>
                    <td className="py-1.5">{i.material}</td>
                    <td className="py-1.5 text-right whitespace-nowrap">{i.quantity} {i.unit}</td>
                    <td className="py-1.5 text-right">{formatCurrency(i.unit_price)}</td>
                    <td className="py-1.5 text-right font-medium">{formatCurrency(i.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="space-y-1 text-xs">
              <Row label="Materials" value={formatCurrency(Number(s.materials_cost) || 0)} />
              <Row label="Freight / Shipping" value={formatCurrency(Number(s.shipping_cost) || 0)} />
              <Row label="Customs & Clearing" value={formatCurrency(Number(s.customs_cost) || 0)} />
              <Row label="Other charges" value={formatCurrency(Number(s.other_cost) || 0)} />
              <div className="border-t border-border/50 pt-1">
                <Row label="Total" value={formatCurrency(Number(s.total_cost) || 0)} bold />
              </div>
              {charges > 0 && Number(s.materials_cost) > 0 && (
                <p className="text-[10px] text-muted-foreground pt-1">
                  Charges add {((charges / Number(s.materials_cost)) * 100).toFixed(0)}% on top of material cost
                </p>
              )}
              {s.received_by && <p className="pt-2 text-muted-foreground">Received by <span className="text-foreground font-medium">{s.received_by}</span></p>}
              {s.notes && <p className="pt-1 text-muted-foreground italic">"{s.notes}"</p>}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Row({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className={cn("flex justify-between", bold && "font-semibold text-sm")}>
      <span className={bold ? "" : "text-muted-foreground"}>{label}</span>
      <span>{value}</span>
    </div>
  );
}

function ShipmentReport({ country, scope, groups, stats }: {
  country: Country;
  scope: string;
  groups: MonthGroup[];
  stats: { total: number; materials: number; logistics: number; count: number; arrived: number; inTransit: number; avgTransit: number | null };
}) {
  return (
    <div className="relative overflow-hidden w-full max-w-[780px] mx-auto bg-white text-[#0a0a0f] p-8 shadow-sm border border-border rounded-xl">
      <div className="space-y-4">
        {/* Header */}
        <div className="flex justify-between items-start pb-4 border-b-2 border-primary/10">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-lg overflow-hidden shrink-0 bg-white border border-border">
              <img src="/logo.jpeg" alt="PPF Abuja Cars Logo" className="w-full h-full object-cover" />
            </div>
            <div>
              <h3 className="font-black text-base uppercase tracking-wide">PPF ABUJACAR</h3>
              <p className="text-[11px] text-gray-500 leading-snug mt-0.5">Plot 5 Bala Kona Street, off Ahmadu Bello</p>
              <p className="text-[11px] text-gray-500 leading-snug">Expressway, Kado, FCT Abuja</p>
              <p className="text-[11px] text-gray-500 mt-0.5">+234 808 535 9774</p>
            </div>
          </div>
          <div className="text-right">
            <h1 className="text-2xl font-black text-primary tracking-tight uppercase">Shipments</h1>
            <p className="text-sm font-semibold text-gray-600 mt-1">{flagFor(country.name)} From {country.name}</p>
          </div>
        </div>

        {/* Meta */}
        <div className="flex justify-between text-xs border-b border-gray-200 pb-3">
          <div>
            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">Covering</p>
            <p className="font-medium">{scope}</p>
          </div>
          <div className="text-right">
            <p className="text-[10px] font-bold text-gray-500 uppercase tracking-wider mb-1">Generated on</p>
            <p className="font-medium">{formatDateTime(new Date().toISOString())}</p>
          </div>
        </div>

        {/* Summary */}
        <div className="grid grid-cols-4 gap-2 text-xs">
          {[
            ["Shipments", `${stats.count}`, `${stats.arrived} arrived · ${stats.inTransit} in transit`],
            ["Materials", formatCurrency(stats.materials), "Cost of PPF materials"],
            ["Freight & customs", formatCurrency(stats.logistics), "Shipping, clearing, other"],
            ["Avg. transit", stats.avgTransit === null ? "—" : `${stats.avgTransit.toFixed(1)} days`, "Shipped → arrived"],
          ].map(([t, v, sub]) => (
            <div key={t} className="rounded-lg border border-gray-200 p-2.5">
              <p className="text-[10px] uppercase tracking-wider text-gray-500 font-semibold">{t}</p>
              <p className="text-sm font-bold mt-0.5">{v}</p>
              <p className="text-[10px] text-gray-500">{sub}</p>
            </div>
          ))}
        </div>

        {/* Table */}
        <table className="w-full text-[11px]">
          <thead>
            <tr className="border-b-2 border-gray-300 text-gray-600">
              <th className="text-left py-2 font-semibold">Shipped</th>
              <th className="text-left py-2 font-semibold">Ref / Shipped by</th>
              <th className="text-left py-2 font-semibold">Materials</th>
              <th className="text-left py-2 font-semibold">Arrived</th>
              <th className="text-right py-2 font-semibold">Days</th>
              <th className="text-right py-2 font-semibold">Total</th>
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key}>
              <tr className="bg-gray-100">
                <td colSpan={5} className="py-1.5 px-1 font-bold">{g.label} <span className="font-normal text-gray-500">· {plural(g.shipments.length, "shipment")}</span></td>
                <td className="py-1.5 px-1 text-right font-bold">{formatCurrency(g.total)}</td>
              </tr>
              {g.shipments.map((s) => (
                <tr key={s.id} className="align-top border-b border-gray-200">
                  <td className="py-2 pr-2 whitespace-nowrap">{formatDateTime(s.shipped_at)}</td>
                  <td className="py-2 pr-2">
                    <div className="font-medium">{s.reference_no || "—"}</div>
                    <div className="text-gray-500">{s.shipped_by}</div>
                    <div className="text-gray-500">{[methodInfo(s.shipping_method).label, s.carrier].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td className="py-2 pr-2">
                    {s.items.map((i, idx) => (
                      <div key={idx}>• {i.material} × {i.quantity} {i.unit}</div>
                    ))}
                  </td>
                  <td className="py-2 pr-2 whitespace-nowrap">
                    {s.arrived_at ? formatDateTime(s.arrived_at) : <span className="text-amber-600 font-medium">In transit</span>}
                    {s.received_by && <div className="text-gray-500">by {s.received_by}</div>}
                  </td>
                  <td className="py-2 pr-2 text-right">{transitDays(s)}</td>
                  <td className="py-2 text-right font-medium whitespace-nowrap">
                    {formatCurrency(Number(s.total_cost) || 0)}
                    {(Number(s.total_cost) || 0) !== (Number(s.materials_cost) || 0) && (
                      <div className="text-[10px] text-gray-500 font-normal">incl. {formatCurrency((Number(s.total_cost) || 0) - (Number(s.materials_cost) || 0))} charges</div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>

        {/* Grand total */}
        <div className="flex justify-end pt-3 border-t-2 border-gray-300">
          <div className="w-72 space-y-1 text-xs">
            <Row label="Materials" value={formatCurrency(stats.materials)} />
            <Row label="Freight, customs & other" value={formatCurrency(stats.logistics)} />
            <div className="flex justify-between text-base font-bold text-primary pt-1">
              <span>Grand total</span>
              <span>{formatCurrency(stats.total)}</span>
            </div>
          </div>
        </div>

        <div className="pt-6 mt-6 border-t border-gray-200 text-center text-[10px] text-gray-500">
          <p className="font-semibold text-gray-800 mb-0.5">Generated by PPF Abuja Cars System</p>
          <p>Plot 5 Bala Kona Street, off Ahmadu Bello Expressway, Kado FCT Abuja · +234 808 535 9774</p>
        </div>
      </div>
    </div>
  );
}
