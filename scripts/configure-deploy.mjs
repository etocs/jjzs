import fs from 'node:fs';
const [id]=process.argv.slice(2);
if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id??'')){
  console.error('Usage: node scripts/configure-deploy.mjs <Cloudflare D1 database UUID>');
  process.exit(1);
}
const config=JSON.parse(fs.readFileSync('wrangler.jsonc','utf8'));
config.d1_databases=[{binding:'REVIEW_DB',database_name:'jjzs-market-review',database_id:id,migrations_dir:'migrations'}];
fs.writeFileSync('deploy.local.json',JSON.stringify(config,null,2)+'\n',{mode:0o600});
