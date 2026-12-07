import type { Kv } from "@/lib/kv";
import type { Storage } from "./service";

/** Price-list documents as rows of the edustyle.kv table. `prefix` namespaces the keys. */
export function kvStorage(kv: Kv, prefix: string): Storage {
  return {
    read: (name) => kv.get(`${prefix}:${name}`),
    write: (name, value) => kv.set(`${prefix}:${name}`, value),
  };
}
