/**
 * Turns the folders in vaults/ into the files the app loads: one Markdown file
 * per note, one folder per vault. Run `npm run build:vaults` after changing
 * anything in vaults/. Each folder must be listed in lib/starter-vaults.ts.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const source = path.join(root, 'vaults');
const target = path.join(root, 'lib', 'starter-vault-notes');
const listed = [...fs.readFileSync(path.join(root, 'lib', 'starter-vaults.ts'), 'utf8').matchAll(/slug: '([^']+)', name: '([^']+)'/g)];
const folders = fs.readdirSync(source, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

const unlisted = folders.filter((folder) => !listed.some(([, , name]) => name === folder));
if (unlisted.length) throw new Error(`Not listed in lib/starter-vaults.ts: ${unlisted.join(', ')}`);

fs.mkdirSync(target, { recursive: true });
for (const [, slug, name] of listed) {
  const folder = path.join(source, name);
  const notes = fs.readdirSync(folder).filter((file) => file.endsWith('.md')).sort((a, b) => a.localeCompare(b, 'en')).map((file) => {
    // The first line is the title, which the app keeps without its "#".
    const text = fs.readFileSync(path.join(folder, file), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim().replace(/^#\s+/, '');
    if (!text) throw new Error(`Empty note: ${name}/${file}`);
    if (text.length > 20000) throw new Error(`Over 20,000 characters: ${name}/${file}`);
    return text;
  });
  if (new Set(notes).size !== notes.length) throw new Error(`The same note twice in ${name}`);
  if (!notes.length || notes.length > 500) throw new Error(`${name} has ${notes.length} notes; a vault holds 1 to 500`);
  fs.writeFileSync(path.join(target, `${slug}.json`), `${JSON.stringify(notes, null, 1)}\n`);
  console.log(`${name}: ${notes.length} notes`);
}
