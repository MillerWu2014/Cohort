import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../api";
import { CollabApi } from "./collab-api";
import {
  isPlanActiveStatus,
  type CollabEscalation,
  type CollabPlanDetail,
  type CollabPlanSummary,
  type TruthEntry,
} from "./collab-types";

export interface AttentionItem {
  id: string;
  kind: "escalation" | "gate1_draft" | "gate3_accept";
  channel: string;
  planId: string;
  title: string;
}

export function useCollabWorkspace({
  project,
  session,
  apiOnline,
}: {
  project?: Project;
  session: string;
  apiOnline: boolean;
}) {
  const api = useMemo(
    () => (project && apiOnline ? new CollabApi(project) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [project?.slug, project?.token, project?.endpoint, project?.bearer, apiOnline],
  );

  const [truthVersion, setTruthVersion] = useState(0);
  const [truthEntries, setTruthEntries] = useState<TruthEntry[]>([]);
  const [plans, setPlans] = useState<CollabPlanSummary[]>([]);
  const [activePlan, setActivePlan] = useState<CollabPlanDetail | null>(null);
  const [openEscalations, setOpenEscalations] = useState<CollabEscalation[]>([]);
  const [collabBusy, setCollabBusy] = useState(false);
  const [collabError, setCollabError] = useState("");
  const reqSeq = useRef(0);

  // Clear stale state immediately when switching projects.
  useEffect(() => {
    setTruthVersion(0);
    setTruthEntries([]);
    setPlans([]);
    setActivePlan(null);
    setOpenEscalations([]);
    setCollabError("");
  }, [project?.slug, project?.endpoint]);

  const refresh = useCallback(async () => {
    if (!api) return;
    const seq = ++reqSeq.current;
    try {
      const [truthRes, plansRes, escRes] = await Promise.all([
        api.listTruth({ status: "active" }),
        api.listPlans(),
        api.listEscalations("open"),
      ]);
      if (seq !== reqSeq.current) return;
      setTruthVersion(truthRes.truth_version);
      setTruthEntries(truthRes.entries);
      setPlans(plansRes.plans);
      setOpenEscalations(escRes.escalations);

      const sessionPlans = session
        ? plansRes.plans.filter((p) => p.channel === session)
        : [];
      const current =
        sessionPlans.find((p) => isPlanActiveStatus(p.status)) ||
        sessionPlans[0] ||
        null;
      if (current) {
        const detail = await api.getPlan(current.id);
        if (seq !== reqSeq.current) return;
        setActivePlan(detail);
      } else {
        setActivePlan(null);
      }
    } catch {
      // Quietly ignore when backend doesn't support /v1/collab or is booting.
    }
  }, [api, session]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll gently while a plan or planner run is actively working so the UI
  // reflects automatic execute -> review -> rework transitions in real time.
  const shouldPoll = useMemo(() => {
    if (!api || !activePlan) return false;
    if (activePlan.plan.status === "running") return true;
    if (
      activePlan.plan.status === "draft" &&
      activePlan.plan.planner_runs.some(
        (r) => r.status === "working" || r.status === "queued",
      )
    ) {
      return true;
    }
    return activePlan.work_items.some((wi) =>
      wi.runs.some(
        (r) =>
          r.status === "working" ||
          r.status === "queued" ||
          r.status === "stop_requested",
      ),
    );
  }, [api, activePlan]);

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [shouldPoll, refresh]);

  const runAction = useCallback(
    async <T,>(work: () => Promise<T>): Promise<T | null> => {
      setCollabBusy(true);
      setCollabError("");
      try {
        const res = await work();
        await refresh();
        return res;
      } catch (err) {
        setCollabError(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setCollabBusy(false);
      }
    },
    [refresh],
  );

  // Build project-wide "待我处理" attention items for the left sidebar.
  const attentionItems = useMemo<AttentionItem[]>(() => {
    const planById = new Map(plans.map((p) => [p.id, p]));
    const items: AttentionItem[] = [];
    for (const esc of openEscalations) {
      const p = planById.get(esc.plan_id);
      if (!p) continue;
      items.push({
        id: esc.id,
        kind: "escalation",
        channel: p.channel,
        planId: p.id,
        title: esc.title,
      });
    }
    for (const p of plans) {
      if (p.status === "ready_for_acceptance") {
        items.push({
          id: `acc:${p.id}`,
          kind: "gate3_accept",
          channel: p.channel,
          planId: p.id,
          title: p.title,
        });
      } else if (p.status === "draft") {
        items.push({
          id: `draft:${p.id}`,
          kind: "gate1_draft",
          channel: p.channel,
          planId: p.id,
          title: p.title,
        });
      }
    }
    return items;
  }, [plans, openEscalations]);

  const sessionPlanStatus = useMemo(() => {
    const map = new Map<string, CollabPlanSummary["status"]>();
    for (const p of plans) {
      const existing = map.get(p.channel);
      if (!existing || isPlanActiveStatus(p.status)) {
        map.set(p.channel, p.status);
      }
    }
    return map;
  }, [plans]);

  return {
    api,
    truthVersion,
    truthEntries,
    plans,
    activePlan,
    openEscalations,
    attentionItems,
    sessionPlanStatus,
    collabBusy,
    collabError,
    clearCollabError: () => setCollabError(""),
    refresh,
    runAction,
  };
}
