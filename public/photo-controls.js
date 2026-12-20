// Camera-only client. No file-picker, no uploads to third parties, no local persistence.
let stream=null;
export function stopPhotoCamera(){if(stream)stream.getTracks().forEach(t=>t.stop());stream=null;}
export async function openPhotoCamera(video){
 stopPhotoCamera();
 const s=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:960}},audio:false});
 if(!video.isConnected){s.getTracks().forEach(t=>t.stop());return;}
 stream=s;video.srcObject=s;await video.play();
}
export async function capturePhoto(video){
 if(!stream||!video.videoWidth||!video.videoHeight)throw Error('camera');
 const canvas=document.createElement('canvas'),scale=Math.min(1,1000/Math.max(video.videoWidth,video.videoHeight));
 canvas.width=Math.round(video.videoWidth*scale);canvas.height=Math.round(video.videoHeight*scale);
 const ctx=canvas.getContext('2d',{alpha:false});ctx.drawImage(video,0,0,canvas.width,canvas.height);
 return new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('camera')),'image/png'));
}
