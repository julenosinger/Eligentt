import { verification } from '../../lib/treasury-deployment.mjs';

export async function onRequestGet({env}){
  const row=await verification(env);
  return Response.json(row,{headers:{'Cache-Control':'no-store'}});
}
