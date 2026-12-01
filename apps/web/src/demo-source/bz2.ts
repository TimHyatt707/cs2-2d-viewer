// @ts-expect-error: the bz2 package ships no types.
import { decompress as bz2 } from "bz2";

export function decompress(data: Uint8Array): Uint8Array {
  return bz2(data, false) as Uint8Array;
}
