import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Download, FileSpreadsheet, Inbox, Loader2, MessageCircle, Phone, Search, Trash2, Upload, Users2, Eye,
  Clock, Flame, PhoneCall, CheckCircle2, RefreshCw, Plus, UserPlus, UserCheck, CalendarClock,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { StatCard } from "@/components/common/StatCard";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { LeadStatusBadge } from "@/components/crm/LeadStatusBadge";
import { CreateLeadDialog } from "@/components/crm/CreateLeadDialog";

const ImportLeadsWizard = lazy(() =>
  import("@/components/crm/ImportLeadsWizard").then((m) => ({ default: m.ImportLeadsWizard })),
);
import { QuickFollowUpDialog } from "@/components/crm/QuickFollowUpDialog";
import { supabase } from "@/integrations/supabase/client";
import { useAgents, useCrmSession } from "@/hooks/use-crm-session";
import { CONTACTED_STATUSES, LEAD_STATUSES, LOAN_TYPES, formatDateTime, inr, todayISO, getWhatsAppUrl, type Lead } from "@/lib/crm";
import { cn } from "@/lib/utils";
import { bulkPermanentDeleteLeadsServerFn, permanentDeleteLeadServerFn } from "@/lib/crm.functions";
import { exportToExcel, exportToCsv } from "@/lib/export-utils";

export const Route = createFileRoute("/_app/leads")({
  validateSearch: (search: Record<string, unknown>): { agent?: string; status?: string } => ({
    agent: typeof search["agent"] === "string" ? search["agent"] : undefined,
    status: typeof search["status"] === "string" ? search["status"] : undefined,
  }),
  head: () => ({
    meta: [
      { title: "All Leads — Hezo CRM" },
      { name: "description", content: "Every lead, every call, every follow-up — searchable across your whole company." },
      { property: "og:title", content: "All Leads — Hezo CRM" },
      { property: "og:description", content: "Manage every lead across your call center operations." },
    ],
  }),
  component: LeadsPage,
});

const PAGE_SIZE = 50;

function LeadsPage() {
  const { data: session, isLoading: sessionLoading } = useCrmSession();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const qc = useQueryClient();
  const companyId = session?.companyId ?? null;
  const isAdmin = session?.isAdmin ?? false;

  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState(search.status ?? "all");
  const [loanType, setLoanType] = useState("all");
  const [filterAgent, setFilterAgent] = useState(search.agent ?? "all");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assignAgent, setAssignAgent] = useState("");
  const [busy, setBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [createLeadOpen, setCreateLeadOpen] = useState(false);
  const [followUpLead, setFollowUpLead] = useState<Lead | null>(null);

  useEffect(() => {
    if (!sessionLoading && session && !session.isAdmin) navigate({ to: "/my-leads", replace: true });
  }, [sessionLoading, session, navigate]);

  useEffect(() => {
    const id = window.setTimeout(() => { setTerm(q.trim()); setPage(0); }, 250);
    return () => window.clearTimeout(id);
  }, [q]);

  // Live Realtime listener (debounced so bulk operations trigger 1 refresh instead of dozens)
  useEffect(() => {
    if (!companyId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`leads-live-${companyId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "leads", filter: `company_id=eq.${companyId}` },
        () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            qc.invalidateQueries({ queryKey: ["all-leads"] });
            qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
          }, 800);
        }
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [companyId, qc]);

  const { data: agents = [] } = useAgents(companyId, isAdmin);

  /* eslint-disable @typescript-eslint/no-explicit-any */
  const applyFilters = (query: any): any => {
    let out = query.eq("company_id", companyId!);
    if (status !== "all") out = out.eq("status", status);
    if (loanType !== "all") out = out.eq("loan_type", loanType);
    if (filterAgent === "unassigned") out = out.is("assigned_to", null);
    else if (filterAgent !== "all") out = out.eq("assigned_to", filterAgent);
    if (term) {
      const like = `%${term.replace(/[,()%]/g, " ")}%`;
      out = out.or(`customer_name.ilike.${like},mobile.ilike.${like},city.ilike.${like}`);
    }
    return out;
  };

  const { data: stats } = useQuery({
    queryKey: ["all-leads-stats", companyId],
    enabled: Boolean(companyId) && isAdmin,
    queryFn: async () => {
      const base = () => supabase.from("leads").select("id", { count: "exact", head: true }).eq("company_id", companyId!);
      const [{ count: total }, { count: assigned }, { count: called }, { count: interested }] = await Promise.all([
        base(),
        base().not("assigned_to", "is", null),
        base().in("status", [...CONTACTED_STATUSES]),
        base().eq("status", "Interested"),
      ]);
      return {
        total: total ?? 0,
        assigned: assigned ?? 0,
        pending: (total ?? 0) - (called ?? 0),
        interested: interested ?? 0,
      };
    },
  });

  const { data: pageData, isFetching } = useQuery({
    queryKey: ["all-leads", companyId, term, status, loanType, filterAgent, page],
    enabled: Boolean(companyId) && isAdmin,
    queryFn: async () => {
      const { data, error, count } = await applyFilters(supabase.from("leads").select("*", { count: "exact" }))
        .order("created_at", { ascending: false })
        .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
      if (error) throw error;
      return { rows: (data ?? []) as Lead[], count: count ?? 0 };
    },
  });

  const rows = pageData?.rows ?? [];
  const totalRows = pageData?.count ?? 0;
  const pageCount = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));

  const assignSingleLead = async (leadId: string, newAgentId: string) => {
    try {
      const now = new Date().toISOString();
      const isAssigned = Boolean(newAgentId);

      // 1. Fetch mobile of this lead
      const { data: leadRec } = await supabase.from("leads").select("mobile").eq("id", leadId).maybeSingle();
      const mob = leadRec?.mobile?.trim();

      const { error } = await supabase
        .from("leads")
        .update({
          assigned_to: isAssigned ? newAgentId : null,
          assigned_at: isAssigned ? now : null,
          status: isAssigned ? "Assigned" : "New",
        })
        .eq("id", leadId);
      if (error) throw error;

      // STRICT RULE: Lock all matching phone numbers in company to this same agent so no other agent gets it
      if (mob) {
        await supabase
          .from("leads")
          .update({
            assigned_to: isAssigned ? newAgentId : null,
            assigned_at: isAssigned ? now : null,
            status: isAssigned ? "Assigned" : "New",
          })
          .eq("mobile", mob)
          .eq("company_id", companyId!);
      }

      if (isAssigned) {
        await supabase.from("lead_assignments").upsert(
          {
            lead_id: leadId,
            company_id: companyId!,
            employee_id: newAgentId,
            assigned_by: session?.userId ?? null,
          },
          { onConflict: "lead_id" }
        );
      }
      toast.success(isAssigned ? "Lead assigned to agent!" : "Lead unassigned");
      qc.invalidateQueries({ queryKey: ["all-leads"] });
      qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
    } catch (e) {
      toast.error("Could not update assignment", { description: e instanceof Error ? e.message : undefined });
    }
  };

  const agentName = useMemo(() => {
    const map = new Map(agents.map((a) => [a.id, a.full_name || a.email]));
    return (id: string | null) => (id ? map.get(id) ?? "Assigned" : "—");
  }, [agents]);

  const toggle = (id: string) => {
    const n = new Set(selected);
    if (n.has(id)) n.delete(id); else n.add(id);
    setSelected(n);
  };
  const allOnPage = rows.length > 0 && rows.every((l) => selected.has(l.id));
  const toggleAll = () => {
    const n = new Set(selected);
    if (allOnPage) rows.forEach((l) => n.delete(l.id));
    else rows.forEach((l) => n.add(l.id));
    setSelected(n);
  };

  const assignSelected = async () => {
    if (!assignAgent || selected.size === 0 || busy) return;
    setBusy(true);
    try {
      const ids = [...selected];
      const { data: selLeads } = await supabase.from("leads").select("mobile").in("id", ids);
      const mobiles = (selLeads ?? []).map((l) => l.mobile?.trim()).filter(Boolean) as string[];
      const now = new Date().toISOString();

      const { error } = await supabase
        .from("leads")
        .update({ assigned_to: assignAgent, assigned_at: now, status: "Assigned" })
        .in("id", ids)
        .eq("company_id", companyId!);
      if (error) throw error;

      // STRICT RULE: Lock all matching phone numbers in company to this agent so no other agent gets it
      if (mobiles.length > 0) {
        await supabase
          .from("leads")
          .update({ assigned_to: assignAgent, assigned_at: now, status: "Assigned" })
          .in("mobile", mobiles)
          .eq("company_id", companyId!);
      }

      await supabase.from("lead_assignments").upsert(
        ids.map((id) => ({ lead_id: id, company_id: companyId!, employee_id: assignAgent, assigned_by: session?.userId ?? null })),
        { onConflict: "lead_id" }
      );
      toast.success(`Assigned ${ids.length} lead${ids.length > 1 ? "s" : ""}`);
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ["all-leads"] });
      qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
    } catch (e) {
      toast.error("Could not assign leads", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(false);
    }
  };

  const [leadToDelete, setLeadToDelete] = useState<Lead | null>(null);

  const bulkDeleteM = useMutation({
    mutationFn: async (ids: string[]) => {
      return await bulkPermanentDeleteLeadsServerFn({ data: { leadIds: ids } });
    },
    onSuccess: (res) => {
      toast.success(`Permanently deleted ${res.count} lead(s)`);
      setSelected(new Set());
      qc.invalidateQueries({ queryKey: ["all-leads"] });
      qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete leads");
    },
  });

  const singleDeleteM = useMutation({
    mutationFn: async (leadId: string) => {
      return await permanentDeleteLeadServerFn({ data: { leadId } });
    },
    onSuccess: () => {
      toast.success("Lead permanently deleted");
      setLeadToDelete(null);
      qc.invalidateQueries({ queryKey: ["all-leads"] });
      qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Failed to delete lead");
    },
  });

  const deleteSelected = () => {
    if (selected.size === 0) return;
    if (window.confirm(`Are you sure you want to permanently delete ${selected.size} selected lead(s)? This cannot be undone.`)) {
      bulkDeleteM.mutate([...selected]);
    }
  };

  const exportLeads = async (format: "xlsx" | "csv") => {
    if (busy) return;
    setBusy(true);
    try {
      const chunk = 1000;
      const out: Lead[] = [];
      for (let from = 0; from < Math.min(totalRows || chunk, 20000); from += chunk) {
        const { data, error } = await applyFilters(supabase.from("leads").select("*"))
          .order("created_at", { ascending: false })
          .range(from, from + chunk - 1);
        if (error) throw error;
        out.push(...((data ?? []) as Lead[]));
        if (!data || data.length < chunk) break;
      }
      if (out.length === 0) { toast.info("Nothing to export for these filters"); return; }
      const rows = out.map((l) => ({
        "Lead ID": l.id,
        "Customer Name": l.customer_name,
        "Mobile": l.mobile,
        "Alternate Mobile": l.alternate_mobile || "",
        "Email": l.email || "",
        "Status": l.status,
        "Assigned Agent": agentName(l.assigned_to),
        "Loan Amount": l.loan_amount || "",
        "Loan Type": l.loan_type || "",
        "City": l.city || "",
        "State": l.state || "",
        "Folder Date": l.folder_date,
        "Last Call At": l.last_call_at ? formatDateTime(l.last_call_at) : "",
        "Created At": formatDateTime(l.created_at),
      }));

      const filename = `hezo-leads-${todayISO()}`;
      if (format === "xlsx") {
        exportToExcel(rows, filename, "Leads");
      } else {
        exportToCsv(rows, filename);
      }
      toast.success(`Exported ${out.length} leads as ${format.toUpperCase()}`);
    } catch (e) {
      toast.error("Export failed", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(false);
    }
  };

  if (sessionLoading) return <p className="text-sm text-muted-foreground">Loading leads…</p>;
  if (!isAdmin) return null;


  return (
    <>
      <PageHeader
        title="All Leads"
        description="Every lead in your company — search, filter, track agent assignments, and add direct leads."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              className="h-9 gap-1.5 gradient-brand text-white font-bold shadow-xs"
              onClick={() => setCreateLeadOpen(true)}
            >
              <UserPlus className="h-4 w-4" />
              <span>+ Add New Lead</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 gap-1.5"
              onClick={() => {
                qc.invalidateQueries({ queryKey: ["all-leads"] });
                qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
                toast.success("Leads refreshed");
              }}
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </Button>
            <Button variant="outline" size="sm" className="h-9" onClick={() => setImportOpen(true)}>
              <Upload className="mr-1.5 h-4 w-4" /> Import CSV
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 gap-1.5 text-xs font-semibold"
              disabled={busy}
              onClick={() => exportLeads("xlsx")}
              title="Export filtered leads as Excel (.xlsx)"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />}
              <span>Export Excel</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-9 gap-1.5 text-xs font-semibold"
              disabled={busy}
              onClick={() => exportLeads("csv")}
              title="Export filtered leads as CSV"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              <span>CSV</span>
            </Button>
            <Button asChild size="sm" variant="secondary" className="h-9 font-semibold">
              <Link to="/daily-leads">Folders / Batches</Link>
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-4">
        <StatCard label="Total Leads" value={stats?.total ?? 0} icon={PhoneCall} tone="brand" hint="in pipeline" />
        <StatCard label="Assigned" value={stats?.assigned ?? 0} icon={Users2} tone="info" hint="with agents" />
        <StatCard label="Pending calls" value={stats?.pending ?? 0} icon={Clock} tone="warning" hint="not contacted" />
        <StatCard label="Interested" value={stats?.interested ?? 0} icon={Flame} tone="success" hint="hot pipeline" />
      </div>

      <div className="mt-4 overflow-hidden rounded-2xl border bg-card card-elevated sm:mt-6">
        {/* Quick Filter Tabs */}
        <div className="flex items-center gap-1.5 border-b bg-muted/20 px-3 py-2 overflow-x-auto text-xs font-semibold">
          <button
            type="button"
            onClick={() => { setFilterAgent("all"); setStatus("all"); setPage(0); }}
            className={cn(
              "px-3 py-1.5 rounded-lg transition-all",
              filterAgent === "all" && status === "all"
                ? "bg-brand text-white shadow-xs font-bold"
                : "text-muted-foreground hover:bg-muted/60"
            )}
          >
            All Leads ({stats?.total ?? 0})
          </button>
          <button
            type="button"
            onClick={() => { setFilterAgent("unassigned"); setPage(0); }}
            className={cn(
              "px-3 py-1.5 rounded-lg transition-all flex items-center gap-1",
              filterAgent === "unassigned"
                ? "bg-amber-500 text-white shadow-xs font-bold"
                : "text-amber-600 dark:text-amber-400 hover:bg-amber-500/10"
            )}
          >
            <span>⚠️ Unassigned ({Math.max(0, (stats?.total ?? 0) - (stats?.assigned ?? 0))})</span>
          </button>
          <button
            type="button"
            onClick={() => {
              if (filterAgent === "unassigned") setFilterAgent("all");
              setStatus("Assigned");
              setPage(0);
            }}
            className={cn(
              "px-3 py-1.5 rounded-lg transition-all flex items-center gap-1",
              status === "Assigned"
                ? "bg-indigo-600 text-white shadow-xs font-bold"
                : "text-muted-foreground hover:bg-muted/60"
            )}
          >
            <Users2 className="h-3.5 w-3.5" />
            <span>Assigned ({stats?.assigned ?? 0})</span>
          </button>
        </div>

        <div className="flex flex-col gap-3 border-b p-3 sm:p-4">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search leads by name, mobile or city…"
                className="h-10 bg-elevated pl-9 text-xs sm:text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              <Select value={status} onValueChange={(v) => { setStatus(v); setPage(0); }}>
                <SelectTrigger className="h-9 text-xs sm:h-10 sm:w-40 sm:text-sm"><SelectValue placeholder="Status" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  {LEAD_STATUSES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={loanType} onValueChange={(v) => { setLoanType(v); setPage(0); }}>
                <SelectTrigger className="h-9 text-xs sm:h-10 sm:w-40 sm:text-sm"><SelectValue placeholder="Loan type" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All loan types</SelectItem>
                  {LOAN_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={filterAgent} onValueChange={(v) => { setFilterAgent(v); setPage(0); }}>
                <SelectTrigger className="h-9 text-xs sm:h-10 sm:w-44 sm:text-sm font-medium"><SelectValue placeholder="Filter Agent" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Agents</SelectItem>
                  <SelectItem value="unassigned" className="text-amber-500 font-semibold">⚠️ Unassigned Only</SelectItem>
                  {agents.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      👤 {a.full_name || a.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {selected.size > 0 && (
            <div className="flex flex-col gap-2 rounded-xl border bg-elevated p-2 sm:flex-row sm:flex-wrap sm:items-center">
              <span className="text-xs font-semibold">{selected.size} selected</span>
              <Select value={assignAgent} onValueChange={setAssignAgent}>
                <SelectTrigger className="h-9 w-full sm:w-52"><SelectValue placeholder="Choose agent" /></SelectTrigger>
                <SelectContent>
                  {agents.map((a) => <SelectItem key={a.id} value={a.id}>{a.full_name || a.email}</SelectItem>)}
                </SelectContent>
              </Select>
              <div className="flex items-center gap-2">
                <Button size="sm" className="gradient-brand text-white font-bold" disabled={busy || !assignAgent} onClick={assignSelected}>
                  <Users2 className="mr-1.5 h-4 w-4" /> Assign Selected ({selected.size})
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="text-destructive hover:bg-destructive/10 border-destructive/30 font-semibold"
                  disabled={busy || bulkDeleteM.isPending}
                  onClick={deleteSelected}
                >
                  {bulkDeleteM.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Trash2 className="mr-1.5 h-4 w-4" />}
                  Delete Selected ({selected.size})
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
              </div>
            </div>
          )}
        </div>

        {isFetching && rows.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading leads…</p>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-20 text-center">
            <span className="grid h-14 w-14 place-items-center rounded-2xl border bg-elevated">
              <Inbox className="h-6 w-6 text-muted-foreground" />
            </span>
            <div>
              <p className="text-[15px] font-semibold">No leads found</p>
              <p className="mt-1 text-sm text-muted-foreground">Import a list or clear your filters to see leads.</p>
            </div>
            <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="mr-1.5 h-4 w-4" /> Import Leads
            </Button>
          </div>
        ) : (
          <>
            {/* Mobile Lead Cards View (< md) */}
            <div className="divide-y md:hidden">
              <div className="flex items-center justify-between bg-muted/20 px-4 py-2 text-xs font-semibold text-muted-foreground">
                <label className="flex items-center gap-2">
                  <Checkbox checked={allOnPage} onCheckedChange={toggleAll} aria-label="Select page" />
                  <span>Select all on page</span>
                </label>
                <span>{totalRows} total</span>
              </div>
              {rows.map((l) => {
                const initials = l.customer_name.split(" ").map((p) => p[0]).slice(0, 2).join("");
                return (
                  <div
                    key={l.id}
                    onClick={() => navigate({ to: "/lead/$leadId", params: { leadId: l.id } })}
                    className="flex flex-col gap-2.5 p-4 transition-colors hover:bg-elevated/50 touch-tap"
                  >
                    <div className="flex items-start gap-3">
                      <div className="pt-0.5" onClick={(e) => e.stopPropagation()}>
                        <Checkbox checked={selected.has(l.id)} onCheckedChange={() => toggle(l.id)} />
                      </div>
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border bg-elevated text-xs font-bold text-brand">
                        {initials}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <p className="truncate text-sm font-bold text-foreground">{l.customer_name}</p>
                          <LeadStatusBadge status={l.status} />
                        </div>
                        <p className="font-mono text-xs text-muted-foreground">{l.mobile}</p>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-bold">{inr(Number(l.loan_amount))}</span>
                          <span className="text-muted-foreground">· {l.loan_type}</span>
                          {l.city && <span className="text-muted-foreground">· {l.city}</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2" onClick={(e) => e.stopPropagation()}>
                      <div className="w-36">
                        <Select
                          value={l.assigned_to || "unassigned"}
                          onValueChange={(val) => assignSingleLead(l.id, val === "unassigned" ? "" : val)}
                        >
                          <SelectTrigger className="h-7 text-[11px] bg-card"><SelectValue placeholder="Assign..." /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="unassigned">Unassigned</SelectItem>
                            {agents.map((a) => (
                              <SelectItem key={a.id} value={a.id}>{a.full_name || a.email}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="flex items-center gap-1">
                        <Button asChild variant="outline" size="sm" className="h-8 gap-1 text-xs">
                          <a href={`tel:${l.mobile}`}><Phone className="h-3.5 w-3.5 text-brand" /> Call</a>
                        </Button>
                        <Button asChild variant="outline" size="sm" className="h-8 gap-1 text-xs">
                          <a href={getWhatsAppUrl(l.mobile)} target="_blank" rel="noreferrer">
                            <MessageCircle className="h-3.5 w-3.5 text-success" /> WhatsApp
                          </a>
                        </Button>
                        <Button asChild variant="ghost" size="icon" className="h-8 w-8" aria-label="Open lead">
                          <Link to="/lead/$leadId" params={{ leadId: l.id }}><Eye className="h-4 w-4" /></Link>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                          title="Delete lead"
                          onClick={() => setLeadToDelete(l)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table View (>= md) */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full text-[13px]">
                <thead className="bg-surface-2 text-left text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  <tr>
                    <th className="w-10 px-4 py-3">
                      <Checkbox checked={allOnPage} onCheckedChange={toggleAll} aria-label="Select page" />
                    </th>
                    <th className="px-4 py-3">Customer</th>
                    <th className="hidden px-4 py-3 lg:table-cell">Loan</th>
                    <th className="hidden px-4 py-3 xl:table-cell">City</th>
                    <th className="hidden px-4 py-3 2xl:table-cell">Folder</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="hidden px-4 py-3 lg:table-cell">Assignee</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((l) => {
                    const initials = l.customer_name.split(" ").map((p) => p[0]).slice(0, 2).join("");
                    return (
                      <tr
                        key={l.id}
                        onClick={() => navigate({ to: "/lead/$leadId", params: { leadId: l.id } })}
                        className="cursor-pointer border-t transition-colors hover:bg-elevated/70"
                      >
                        <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <Checkbox checked={selected.has(l.id)} onCheckedChange={() => toggle(l.id)} />
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border bg-elevated text-[11px] font-bold text-brand">
                              {initials}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate font-semibold text-foreground">{l.customer_name}</p>
                              <p className="truncate font-mono text-[11px] text-muted-foreground">{l.mobile}</p>
                            </div>
                          </div>
                        </td>
                        <td className="hidden px-4 py-2.5 lg:table-cell">
                          <p className="font-medium">{inr(Number(l.loan_amount))}</p>
                          <p className="text-[11px] text-muted-foreground">{l.loan_type}</p>
                        </td>
                        <td className="hidden px-4 py-2.5 text-muted-foreground xl:table-cell">{l.city || "—"}</td>
                        <td className="hidden px-4 py-2.5 text-muted-foreground 2xl:table-cell">{l.folder_date}</td>
                        <td className="px-4 py-2.5"><LeadStatusBadge status={l.status} /></td>
                        <td className="hidden px-4 py-2.5 lg:table-cell" onClick={(e) => e.stopPropagation()}>
                          <Select
                            value={l.assigned_to || "unassigned"}
                            onValueChange={(val) => assignSingleLead(l.id, val === "unassigned" ? "" : val)}
                          >
                            <SelectTrigger className="h-7 text-xs w-36 border-muted bg-card/80 font-medium">
                              <SelectValue placeholder="Assign agent..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="unassigned" className="text-muted-foreground">Unassigned</SelectItem>
                              {agents.map((a) => (
                                <SelectItem key={a.id} value={a.id}>{a.full_name || a.email}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </td>
                        <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <div className="flex justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-amber-600 hover:text-amber-500 hover:bg-amber-500/10"
                              aria-label="Follow-up"
                              title="Set Quick Follow-up"
                              onClick={() => setFollowUpLead(l)}
                            >
                              <CalendarClock className="h-4 w-4" />
                            </Button>
                            <Button asChild variant="ghost" size="icon" className="h-8 w-8" aria-label="Call">
                              <a href={`tel:${l.mobile}`}><Phone className="h-4 w-4" /></a>
                            </Button>
                            <Button asChild variant="ghost" size="icon" className="h-8 w-8 text-emerald-600 hover:text-emerald-500 hover:bg-emerald-500/10" aria-label="WhatsApp">
                              <a href={getWhatsAppUrl(l.mobile)} target="_blank" rel="noreferrer" title="WhatsApp Chat">
                                <MessageCircle className="h-4 w-4" />
                              </a>
                            </Button>
                            <Button asChild variant="ghost" size="icon" className="h-8 w-8" aria-label="Open lead">
                              <Link to="/lead/$leadId" params={{ leadId: l.id }}><Eye className="h-4 w-4" /></Link>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                              title={`Delete ${l.customer_name}`}
                              onClick={() => setLeadToDelete(l)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {totalRows > 0 && (
          <div className="flex flex-col gap-2 border-t p-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
            <span>
              <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
              Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, totalRows)} of {totalRows}
            </span>
            <div className="flex items-center justify-between gap-2 sm:justify-end">
              <Button variant="outline" size="sm" disabled={page === 0} onClick={() => { setPage((p) => p - 1); setSelected(new Set()); }}>Previous</Button>
              <span>Page {page + 1} / {pageCount}</span>
              <Button variant="outline" size="sm" disabled={page + 1 >= pageCount} onClick={() => { setPage((p) => p + 1); setSelected(new Set()); }}>Next</Button>
            </div>
          </div>
        )}
      </div>

      {importOpen && (
        <Suspense fallback={null}>
          <ImportLeadsWizard
            open={importOpen}
            onOpenChange={setImportOpen}
            companyId={companyId}
            userId={session?.userId ?? null}
            folderDate={todayISO()}
            onViewImported={() => {
              qc.invalidateQueries({ queryKey: ["all-leads"] });
              qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
            }}
          />
        </Suspense>
      )}

      <CreateLeadDialog
        open={createLeadOpen}
        onOpenChange={setCreateLeadOpen}
        companyId={companyId}
        adminUserId={session?.userId ?? null}
        onSuccess={() => {
          qc.invalidateQueries({ queryKey: ["all-leads"] });
          qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
        }}
      />

      {/* Delete Single Lead Dialog */}
      <Dialog open={Boolean(leadToDelete)} onOpenChange={(open) => !open && setLeadToDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-destructive flex items-center gap-2">
              <Trash2 className="h-5 w-5" /> Delete Lead {leadToDelete?.customer_name}
            </DialogTitle>
            <DialogDescription>
              Are you sure you want to permanently delete <strong>{leadToDelete?.customer_name}</strong> ({leadToDelete?.mobile})?
              <br /><br />
              This will permanently remove this lead and all associated call records. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={singleDeleteM.isPending} onClick={() => setLeadToDelete(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={singleDeleteM.isPending}
              onClick={() => {
                if (leadToDelete) singleDeleteM.mutate(leadToDelete.id);
              }}
            >
              {singleDeleteM.isPending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Trash2 className="mr-1 h-4 w-4" />}
              Delete Lead
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quick Follow-Up Modal */}
      <QuickFollowUpDialog
        lead={followUpLead}
        employeeId={session?.userId || ""}
        open={Boolean(followUpLead)}
        onOpenChange={(o) => !o && setFollowUpLead(null)}
        onSuccess={() => {
          qc.invalidateQueries({ queryKey: ["all-leads"] });
          qc.invalidateQueries({ queryKey: ["all-leads-stats"] });
        }}
      />
    </>
  );
}
