// Local, deterministic photo quality checks. No external service or contamination classifier.
// Only accept bounded, non-interlaced, 8-bit RGB/RGBA PNG produced by the camera canvas.
// Decode actual pixels rather than trusting MIME or EXIF; strip metadata when storing.
import {inflateSync, deflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
const SIG=Buffer.from([137,80,78,71,13,10,26,10]);
function crc32(buf){let c=-1;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^-1)>>>0;}
function chunk(type,data){const t=Buffer.from(type);const b=Buffer.alloc(data.length+12);b.writeUInt32BE(data.length);t.copy(b,4);data.copy(b,8);b.writeUInt32BE(crc32(b.subarray(4,8+data.length)),8+data.length);return b;}
function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
export function inspectPhoto(buf){
 if(buf.length>5*1024*1024||!buf.subarray(0,8).equals(SIG))throw Error('photo_format');
 let w,h,bpp,header=false,end=false;const idat=[];
 for(let i=8;i+12<=buf.length;){
  const n=buf.readUInt32BE(i),stop=i+12+n;if(stop>buf.length)throw Error('photo_format');
  const type=buf.toString('ascii',i+4,i+8),d=buf.subarray(i+8,i+8+n);
  if(crc32(buf.subarray(i+4,i+8+n))!==buf.readUInt32BE(i+8+n))throw Error('photo_format');
  if(type==='IHDR'){if(header||i!==8||n!==13)throw Error('photo_format');header=true;w=d.readUInt32BE(0);h=d.readUInt32BE(4);bpp=d[9]===2?3:d[9]===6?4:0;
   if(w<320||h<240||w>1280||h>1280||!bpp||d[8]!==8||d[10]||d[11]||d[12])throw Error('photo_format');}
  else if(type==='IDAT'){if(!header)throw Error('photo_format');idat.push(d);}
  else if(type==='IEND'){if(n||stop!==buf.length)throw Error('photo_format');end=true;break;}
  else if(type[0]===type[0].toUpperCase())throw Error('photo_format');
  i=stop;
 }
 if(!header||!end||!idat.length)throw Error('photo_format');
 const stride=w*bpp,raw=inflateSync(Buffer.concat(idat),{maxOutputLength:(stride+1)*h});
 if(raw.length!==(stride+1)*h)throw Error('photo_format');
 const rgb=Buffer.alloc(w*h*3),prev=Buffer.alloc(stride),row=Buffer.alloc(stride);
 let sum=0,sq=0,edge=0,edges=0;const lum=new Float32Array(w*h);
 for(let y=0;y<h;y++){const off=y*(stride+1),f=raw[off];if(f>4)throw Error('photo_format');
  for(let x=0;x<stride;x++){const a=x>=bpp?row[x-bpp]:0,b=prev[x],c=x>=bpp?prev[x-bpp]:0;row[x]=(raw[off+x+1]+[0,a,b,(a+b)>>1,paeth(a,b,c)][f])&255;}
  for(let x=0;x<w;x++){const i=y*w+x,j=x*bpp;if(bpp===4&&row[j+3]!==255)throw Error('photo_format');
   const r=row[j],g=row[j+1],b=row[j+2];rgb.set([r,g,b],i*3);const l=.2126*r+.7152*g+.0722*b;lum[i]=l;sum+=l;sq+=l*l;
   if(x){edge+=Math.abs(l-lum[i-1]);edges++;}if(y){edge+=Math.abs(l-lum[i-w]);edges++;}
  }row.copy(prev);
 }
 const mean=sum/lum.length,contrast=Math.sqrt(Math.max(0,sq/lum.length-mean*mean)),detail=edge/edges;
 if(mean<25||mean>240||contrast<5||detail<.7)throw Error('photo_quality');
 // Re-encode without ancillary chunks (including EXIF, text, GPS), canonical pixel hash for duplicates.
 const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(w);ihdr.writeUInt32BE(h,4);ihdr[8]=8;ihdr[9]=2;
 const clean=Buffer.alloc((w*3+1)*h);for(let y=0;y<h;y++)rgb.copy(clean,y*(w*3+1)+1,y*w*3,(y+1)*w*3);
 return {bytes:Buffer.concat([SIG,chunk('IHDR',ihdr),chunk('IDAT',deflateSync(clean)),chunk('IEND',Buffer.alloc(0))]),digest:createHash('sha256').update(ihdr).update(rgb).digest('hex'),quality:{width:w,height:h,brightness:Math.round(mean),detail:Math.round(detail*10)/10}};
}
