// kur.mjs testinde Cloudflare CLI'ının yerine geçer; çağrıları kaydeder.
const fs = require("node:fs");
const stateFile = process.env.FAKE_STATE;
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
const args = process.argv.slice(2);
const cmd = args.join(" ");
state.calls.push(cmd);
const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
if (cmd === "whoami") console.log(state.loggedIn ? "You are logged in" : "You are not authenticated. Please run `wrangler login`.");
else if (cmd === "login") state.loggedIn = true;
else if (cmd === "d1 list --json") console.log(" ⛅️ wrangler\n" + JSON.stringify(state.dbs));
else if (args[0] === "d1" && args[1] === "create") state.dbs.push({ uuid: "11111111-2222-3333-4444-555555555555", name: args[2] });
else if (cmd === "deploy") fs.writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, JSON.stringify({ type: "wrangler-session" }) + "\n" + JSON.stringify({ type: "deploy", targets: [state.url, "schedule: 17 3 * * *"] }) + "\n");
else if (args[0] === "secret" && args[1] === "list") console.log(JSON.stringify(Object.keys(state.secrets).map((name) => ({ name, type: "secret_text" }))));
else if (args[0] === "secret" && args[1] === "put") state.secrets[args[2]] = fs.readFileSync(0, "utf8");
save();
