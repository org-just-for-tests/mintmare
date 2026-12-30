// Makes the shared public set on testnet, or keeps it alive: `node shared/deploy.ts`.
// The secret comes from MINTMARE_SHARED_SECRET, or ~/.mintmare/shared-secret. It is never printed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { NetworkError, TESTNET } from "../runner/src/net.ts";
import { isSecret, keepSharedSet, newSecret, type Registry } from "../runner/src/shared.ts";

const file = new URL("registry.json", import.meta.url);
const registry: Registry | undefined = existsSync(file)
  ? JSON.parse(readFileSync(file, "utf8"))
  : undefined;

/** A new set gets a new secret. An existing one is never replaced. */
function findSecret(): string | undefined {
  const folder = join(homedir(), ".mintmare");
  const kept = join(folder, "shared-secret");
  let secret = process.env["MINTMARE_SHARED_SECRET"]?.trim();
  if (!secret && existsSync(kept)) secret = readFileSync(kept, "utf8").trim();
  if (!secret && !registry) {
    secret = newSecret();
    mkdirSync(folder, { recursive: true });
    writeFileSync(kept, `${secret}\n`, { flag: "wx", mode: 0o600 });
    console.log(`A new secret is in ${kept}. Keep it safe.`);
  }
  if (secret && !isSecret(secret)) {
    throw new Error("the shared secret is not a Stellar secret key");
  }
  return secret || undefined;
}

/** Every step checks what is already there, so after a network problem it is safe to start over. */
async function keep(secret: string | undefined, attempts = 4): Promise<Registry> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await keepSharedSet(TESTNET, registry, secret, (text) => console.log(`  ${text}`));
    } catch (error) {
      if (!(error instanceof NetworkError) || attempt === attempts) throw error;
      console.log(`  network trouble, trying again: ${error.message}`);
      await new Promise((done) => setTimeout(done, attempt * 15_000));
    }
  }
}

const set = await keep(findSecret());
const text = `${JSON.stringify(set, null, 2)}\n`;
if (!existsSync(file) || readFileSync(file, "utf8").replace(/\r\n/g, "\n") !== text) {
  writeFileSync(file, text);
  console.log("Wrote shared/registry.json");
}
console.log("The shared set is ready.");
