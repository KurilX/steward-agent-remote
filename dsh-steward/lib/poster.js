import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

// 用隔离的临时浏览器配置排版本地静态报表，不访问用户的浏览器配置。
export async function snapshotPoster(html, output) {
  const browser = [process.env['ProgramFiles(x86)'],process.env.ProgramFiles].filter(Boolean)
    .flatMap(base=>['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe'].map(p=>path.join(base,p)))
    .find(file=>fs.existsSync(file))
  if (!browser) throw new Error('未找到本机 Edge 或 Chrome')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'dsh-overview-'))
  try {
    const page = path.join(dir,'report.html')
    const args = ['--headless','--no-first-run','--no-default-browser-check','--disable-background-networking',
      '--disable-extensions','--hide-scrollbars','--force-device-scale-factor=1','--user-data-dir='+path.join(dir,'profile')]
    const run = (...params)=>exec(browser,[...args,...params,pathToFileURL(page).href],{windowsHide:true,timeout:20000,maxBuffer:4194304})
    fs.writeFileSync(page,html.replace('</body>', '<script>document.title="height-"+document.body.offsetHeight</script></body>'))
    const { stdout } = await run('--window-size=1160,700','--dump-dom')
    const height = Number(stdout.match(/<title>height-(\d+)<\/title>/)?.[1])
    if (!height || height>11000) throw new Error('总览超出单图尺寸')
    await run('--window-size=1160,'+(height+4),'--screenshot='+output)
    if (!fs.existsSync(output) || fs.statSync(output).size < 1024) throw new Error('图片未生成')
  } finally {
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:150})
  }
}
