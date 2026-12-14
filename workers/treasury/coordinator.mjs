// Private Durable Object. No public route or binding is provisioned here.
// One object per chain + vault in a separate environment namespace. Never
// key by application, signer or wallet: all of them spend the same liquidity.
import '../../shared/treasuryIntegrity.js';
const {check,uint}=globalThis.TreasuryIntegrity;
const hash=x=>/^0x[0-9a-f]{64}$/.test(x);
export class TreasuryCoordinator {
  constructor(state) { this.storage=state.storage; }
  async fetch(request){
    try{
      if(request.method==='GET'&&new URL(request.url).pathname==='/ready'){
        await this.storage.get('health');
        return Response.json({ready:true});
      }
      return Response.json(await this.apply(await request.json()));
    }
    catch {return Response.json({error:'Treasury reconciliation required'},{status:409});}
  }
  apply(command){
    const {action,operation,fingerprint,token,amount,snapshot,txHash,proof}=command;
    check(hash(operation)&&hash(fingerprint)&&/^0x[0-9a-f]{40}$/.test(token),'Identity');
    const key='operation:'+operation;
    const credit=command.kind==='mint';
    check(credit||command.kind==='payout','Unknown operation');
    const pool='liquidity:'+token;
    return this.storage.transaction(async txn=>{
      const now=Date.now();
      const old=await txn.get(key);
      if(old)check(old.fingerprint===fingerprint && old.token===token && old.amount===amount &&
        old.kind===command.kind,'Conflicting payload');
      if(action==='lookup')return {record:old??null};
      const book=await txn.get(pool)??{block:0,holds:{}};
      if(action==='claim'||action==='reserve'){
        if(old && !(action==='claim'&&old.status==='reserved'))return {record:old};
        check(uint(amount)>0n,'Invalid amount');
        if(!credit){
          const {block,blockHash,at,available}=snapshot;
          check(Number.isSafeInteger(block)&&block>0&&block>=book.block&&hash(blockHash)&&
            Number.isSafeInteger(at)&&now-at>=0&&now-at<5000,'Obsolete snapshot');
          if(block===book.block)check(blockHash===book.blockHash&&
            (book.available==null||available===book.available),'Conflicting block');
          let free=uint(available);
          for(const [id,h] of Object.entries(book.holds)){
            if(h.expires && h.expires<=now){
              const row=await txn.get('operation:'+id);
              check(row.status==='reserved','Active hold');
              await txn.put('operation:'+id,{...row,status:'expired'});
              delete book.holds[id];
            }else if(id!==operation)free-=uint(h.amount);
          }
          if(old&&old.expires<=now){
            await txn.put(pool,book);
            return {record:{...old,status:'expired'}};
          }
          check(free>=uint(amount),'Insufficient liquidity');
          Object.assign(book,{block,blockHash,available});
          book.holds[operation]={amount,expires:action==='reserve'?now+5000:null};
          await txn.put(pool,book);
        }else check(action==='claim','Mint cannot reserve');
        const record={operation,token,fingerprint,amount,kind:command.kind,createdAt:old?.createdAt??now,
          status:action==='reserve'?'reserved':'submitting',expires:action==='reserve'?now+5000:null};
        await txn.put(key,record);
        return {record,acquired:true};
      }
      check(old,'Unknown operation');
      if(action==='cancel'){
        if(old.status==='cancelled')return {record:old};
        check(old.status==='reserved','Cannot expire submitted funds');
        delete book.holds[operation];
        await txn.put(pool,book);
        old.status='cancelled';
      }else{
        check(hash(txHash)&&(!old.txHash||old.txHash===txHash),'Transaction conflict');
        if(['confirmed','reverted'].includes(old.status))return {record:old};
        check(['submitting','pending'].includes(old.status),'Invalid transition');
        const identity='tx:'+txHash;
        const owner=await txn.get(identity);
        check(!owner||owner===operation,'Duplicate receipt');
        await txn.put(identity,operation);
        old.txHash=txHash;
        old.status='pending';
        if(action==='resolve'){
          // Caller has independently checked canonical block, calldata and events.
          check(proof?.txHash===txHash&&hash(proof.blockHash)&&Number.isSafeInteger(proof.block)&&
            proof.block>0&&[0,1].includes(proof.status),'Missing receipt');
          if(!credit){
            check(book.holds[operation],'Missing hold');
            if(book.block===proof.block)check(book.blockHash===proof.blockHash,'Reorg');
            if(book.block<proof.block)Object.assign(book,{block:proof.block,blockHash:proof.blockHash,available:null});
            delete book.holds[operation];
            await txn.put(pool,book);
          }
          old.status=proof.status?'confirmed':'reverted';
          old.proof=proof;
        }else check(action==='submitted','Unknown action');
      }
      await txn.put(key,old);
      return {record:old};
    });
  }
}
