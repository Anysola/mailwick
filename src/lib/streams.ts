import "server-only";
import { shared } from "./shared";
import { Streams } from "./slots";

/** Open live-update streams; each holds a connection to the mail server. */
export const streams = shared("streams", () => new Streams({ session: 5, account: 15, total: 500 }));
