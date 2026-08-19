const bun = Bun.which("bun");
if (!bun) throw new Error("bun not on PATH");

const root = process.cwd();
console.log(bun);
console.log(`--env-file=${root}/.env`);
console.log(`${root}/src/index.ts`);
