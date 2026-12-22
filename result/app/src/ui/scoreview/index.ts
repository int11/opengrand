// Placeholder of branch rd-shell: the score task's file of the same path replaces it at the merge.
import type { AppContext } from "../context.ts";
import type { FullViews } from "../fullviews.ts";

export function createFullViews(ctx: AppContext): FullViews {
  void ctx;
  return { openScore: () => {}, openRecord: () => {} };
}
