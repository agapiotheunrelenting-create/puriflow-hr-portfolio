// The contract pack once the probation is confirmed (the owner, 23 Nov 2026: "Details now, contract later"): the server
// makes the contract, the Letter of Employment and a Duties & Responsibilities draft ready; Send for signing then ticks
// them. A D&R draft is finalised by its signatory first, so that opens instead.
import type { NavigateFunction } from "react-router-dom";
import { api } from "../api";

export async function startContractPack(employeeId: number, nav: NavigateFunction, toast: (m: string, bad?: boolean) => void) {
  try {
    const r = await api.post<{ contractId: number | null; letterId: number | null; dutiesFinal: boolean; dutiesDraftId: number | null }>(`/api/employees/${employeeId}/contract-pack`, {});
    if (!r.dutiesFinal && r.dutiesDraftId) {
      toast("Finalise the Duties & Responsibilities, then Send for signing");
      nav(`/hr-documents/${r.dutiesDraftId}`);
      return;
    }
    nav(`/team/${employeeId}?sign=1`);
  } catch (e) {
    toast((e as Error).message, true);
  }
}
