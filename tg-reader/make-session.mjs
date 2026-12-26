// س-۱۳۹: run ONLY on your own computer. It signs the separate reader account in once and prints a session line
// that you paste into the repository secret TG_READER_SESSION. Nothing is sent anywhere else; nothing is saved to disk.
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";

const rl = createInterface({ input: stdin, output: stdout });
const ask = (q) => rl.question(q);
const apiId = Number((await ask("API ID: ")).trim());
const apiHash = (await ask("API hash: ")).trim();
const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 3 });
await client.start({
  phoneNumber: async () => (await ask("Phone number of the separate account (with +): ")).trim(),
  phoneCode: async () => (await ask("Code Telegram sent you: ")).trim(),
  password: async () => (await ask("Two-step password (Enter if none): ")).trim(),
  onError: (e) => console.error("Error:", e.message),
});
console.log("\n=== Copy the whole line below into the secret TG_READER_SESSION ===\n");
console.log(client.session.save());
console.log("\n=== Do not send this line to anyone. Close this window after copying. ===");
await client.disconnect();
rl.close();
process.exit(0);
