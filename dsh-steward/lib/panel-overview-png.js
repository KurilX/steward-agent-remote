// Generated entirely from four bounded nonnegative integers. Never accepts markup, paths, pixels or arbitrary strings.
import {deflateSync} from 'node:zlib'
const chars={
 A:'01110100011000111111100011000110001',B:'11110100011000111110100011000111110',C:'01111100001000010000100001000001111',
 D:'11110100011000110001100011000111110',E:'11111100001000011110100001000011111',F:'11111100001000011110100001000010000',
 G:'01111100001000010111100011000101111',H:'10001100011000111111100011000110001',I:'11111001000010000100001000010011111',
 J:'00111000100001000010000101001001100',K:'10001100101010011000101001001010001',L:'10000100001000010000100001000011111',
 M:'10001110111010110101100011000110001',N:'10001110011010110011100011000110001',O:'01110100011000110001100011000101110',
 P:'11110100011000111110100001000010000',Q:'01110100011000110001101011001001101',R:'11110100011000111110101001001010001',
 S:'01111100001000001110000010000111110',T:'11111001000010000100001000010000100',U:'10001100011000110001100011000101110',
 V:'10001100011000110001100010101000100',W:'10001100011000110101101011101110001',X:'10001100010101000100010101000110001',
 Y:'10001100010101000100001000010000100',Z:'11111000010001000100010001000011111',' ':'0'.repeat(35),
 0:'01110100011001110101110011000101110',1:'00100011000010000100001000010001110',2:'01110100010000100010001000100011111',
 3:'11110000010000101110000010000111110',4:'00010001100101010010111110001000010',5:'11111100001000011110000010000111110',
 6:'01110100001000011110100011000101110',7:'11111000010001000100010000100001000',8:'01110100011000101110100011000101110',9:'01110100011000101111000010000101110'}
const tab=Array.from({length:256},(_,n)=>{for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0})
function chunk(type,data){const out=Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);out.write(type,4,4,'ascii');data.copy(out,8);let c=0xffffffff;for(const b of out.subarray(4,-4))c=tab[(c^b)&255]^(c>>>8);out.writeUInt32BE((c^0xffffffff)>>>0,out.length-4);return out}
export function overviewPng(counts){
 const keys=['total','working','attention','idle']
 if(keys.some(k=>!Number.isSafeInteger(counts?.[k])||counts[k]<0||counts[k]>9999))throw Error('统计值无效')
 const width=640,height=320,stride=1+width*3,p=Buffer.alloc(stride*height)
 const rect=(x,y,w,h,rgb)=>{for(let iy=y;iy<y+h;iy++){let at=iy*stride+1+x*3;for(let ix=0;ix<w;ix++){p[at++]=rgb[0];p[at++]=rgb[1];p[at++]=rgb[2]}}}
 const text=(x,y,str,s,color)=>{for(const ch of str){const g=chars[ch];for(let i=0;i<35;i++)if(g[i]==='1')rect(x+(i%5)*s,y+Math.floor(i/5)*s,s,s,color);x+=6*s}}
 rect(0,0,width,height,[17,30,40]);text(24,22,'STEWARD',3,[240,244,237]);text(180,26,'SESSION OVERVIEW',2,[118,205,192])
 const colors=[[125,190,225],[97,209,176],[246,178,103],[158,165,185]]
 const labels=['WATCHED','WORKING','ATTENTION','IDLE']
 keys.forEach((k,i)=>{const x=24+300*(i%2),y=68+120*Math.floor(i/2);rect(x,y,288,108,[33,51,63]);rect(x,y,5,108,colors[i]);text(x+16,y+12,labels[i],2,colors[i]);text(x+16,y+42,String(counts[k]),7,[244,245,237]);rect(x+175,y+90,94,4,[60,75,85]);const progress=Math.round(94*(counts[k]/Math.max(1,counts.total)));if(progress)rect(x+175,y+90,Math.min(94,progress),4,colors[i])})
 const h=Buffer.alloc(13);h.writeUInt32BE(width);h.writeUInt32BE(height,4);h[8]=8;h[9]=2
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(p)),chunk('IEND',Buffer.alloc(0))])
}
