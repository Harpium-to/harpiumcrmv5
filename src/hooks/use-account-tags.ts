"use client";

import { useCallback, useEffect, useState } from "react";

import { useAuth } from "@/hooks/use-auth";
import { createClient } from "@/lib/supabase/client";
import type { Tag } from "@/types";

/**
 * The CRM's tags, by name. Scoped to the account in front: someone in
 * several CRMs (the agency) must not be offered another CRM's tags.
 */
export function useAccountTags(enabled = true) {
  const { accountId } = useAuth();
  const [tags, setTags] = useState<Tag[]>([]);
  const [loading, setLoading] = useState(false);

  const reload = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const { data } = await createClient()
        .from("tags")
        .select("*")
        .eq("account_id", accountId)
        .order("name");
      setTags((data as Tag[] | null) ?? []);
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  return { tags, loading, reload };
}
