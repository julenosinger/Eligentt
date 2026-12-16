import {crc32,deflateRawSync} from 'node:zlib';

// One genuine ZIP/Deflate worksheet and a shared string table, offline.
export function workbook(cell){
  const xml='<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1">'+cell+'</c>'+
    '<c r="C1" t="inlineStr"><is><t>USDC</t></is></c></row></sheetData></worksheet>';
  const files=[['xl/worksheets/sheet1.xml',xml],['xl/sharedStrings.xml','<sst><si><t>0x'+'3'.repeat(40)+'</t></si></sst>']];
  const parts=[],index=[];
  let offset=0;
  for(const [name,data] of files){
    const body=deflateRawSync(data),head=Buffer.alloc(30),dir=Buffer.alloc(46);
    head.writeUInt32LE(0x04034b50);head.writeUInt16LE(20,4);head.writeUInt16LE(8,8);
    head.writeUInt32LE(crc32(data),14);head.writeUInt32LE(body.length,18);head.writeUInt32LE(data.length,22);
    head.writeUInt16LE(name.length,26);
    dir.writeUInt32LE(0x02014b50);dir.writeUInt16LE(20,4);head.copy(dir,6,4);
    dir.writeUInt32LE(offset,42);
    parts.push(head,Buffer.from(name),body);index.push(dir,Buffer.from(name));
    offset+=head.length+name.length+body.length;
  }
  const end=Buffer.alloc(22),central=Buffer.concat(index);
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(2,8);end.writeUInt16LE(2,10);
  end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
  return [...Buffer.concat([...parts,central,end])];
}
