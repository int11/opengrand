// The piano's connection as the full views need it: it went away, and what to say to the piano once it is back.
// main.ts sends "session" on ctx.midi each time the app has another session, or none.
import type { AppContext } from "../context.ts";

/** Nothing can be played to or heard from the piano. A session still being set up is not lost. */
export function lost(ctx: AppContext): boolean {
  const s = ctx.session();
  return !s || s.state === "closed";
}

/** `fn` at every change of the connection; returns the unsubscribe. */
function watch(ctx: AppContext, fn: () => void): () => void {
  let off: (() => void) | undefined;
  const attach = () => {
    off?.();
    off = ctx.session()?.onState(fn);
  };
  const other = () => { attach(); fn(); };
  attach();
  ctx.midi.addEventListener("session", other);
  return () => {
    off?.();
    ctx.midi.removeEventListener("session", other);
  };
}

/** `gone` each time the connection is lost; returns the unsubscribe. */
export function onLost(ctx: AppContext, gone: () => void): () => void {
  let up = !lost(ctx);
  return watch(ctx, () => {
    const was = up;
    up = !lost(ctx);
    if (was && !up) gone();
  });
}

let owed: Uint8Array[] = [];
/** The piano went away with keys and pedals down: `ms` lets them go, as soon as it is back - the view may be closed by
 *  then. */
export function releaseLater(ctx: AppContext, ms: Uint8Array[]): void {
  if (!ms.length) return;
  owed.push(...ms);
  if (owed.length > ms.length) return; // already waiting
  const stop = watch(ctx, () => {
    const s = ctx.session();
    if (s?.state !== "ready") return;
    stop();
    const all = owed;
    owed = [];
    s.sendRawMany(all);
  });
}
