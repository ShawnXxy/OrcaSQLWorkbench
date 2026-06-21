import { PacketReader } from '../protocol/PacketReader';
import { ColumnDef } from '../model/QueryResult';

/** Parse a ColumnDefinition41 packet into a ColumnDef. */
export function parseColumnDef(payload: Uint8Array): ColumnDef {
  const r = new PacketReader(payload);
  r.readLenEncString(); // catalog ("def")
  r.readLenEncString(); // schema
  const table = r.readLenEncString();
  r.readLenEncString(); // org_table
  const name = r.readLenEncString();
  r.readLenEncString(); // org_name
  r.readLenEncInt();    // length of the fixed-length fields (0x0c)
  const charset = r.readUInt16();
  const columnLength = r.readUInt32();
  const type = r.readUInt8();
  const flags = r.readUInt16();
  const decimals = r.readUInt8();
  // trailing 2 filler bytes are ignored

  const col = new ColumnDef();
  col.name = name !== null ? name : '';
  col.table = table !== null ? table : '';
  col.type = type;
  col.charset = charset;
  col.columnLength = columnLength;
  col.flags = flags;
  col.decimals = decimals;
  return col;
}
