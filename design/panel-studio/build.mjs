import fs from 'node:fs';import path from 'node:path';import{fileURLToPath}from'node:url';
const d=path.dirname(fileURLToPath(import.meta.url)),host=path.resolve(d,'../../dsh-steward/client.js'),src=fs.readFileSync(path.join(d,'studio.js'),'utf8').replace('export function','function'),css=JSON.stringify(fs.readFileSync(path.join(d,'studio.css'),'utf8')),code=src+'\nconst STUDIO_CSS='+css+';\n';
const html='<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; connect-src \'none\'"><title>总管家 · 三套界面选型</title><style>html,body{margin:0;background:#141a18;height:100%}#preview{display:block;height:100%}</style><div id="preview"></div><script>'+code+'mountStudio(document.getElementById("preview").attachShadow({mode:"open"}),STUDIO_CSS);</script></html>';
fs.writeFileSync(path.join(d,'Steward-Panel-Studio.html'),html);
const start='    /* BEGIN GENERATED PANEL STUDIO */',end='    /* END GENERATED PANEL STUDIO */',current=fs.readFileSync(host,'utf8'),s=current.indexOf(start),e=current.indexOf(end);
if(s<0||e<s)throw Error('panel studio markers missing');
fs.writeFileSync(host,current.slice(0,s)+start+'\n'+code+end+current.slice(e+end.length));
