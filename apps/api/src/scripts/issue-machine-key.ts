import { randomBytes } from 'crypto';
import { hash } from 'bcrypt';
import { createConnection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';

// Cấp API key cho máy RVM khi chưa có admin web (ví dụ máy chủ vừa dựng trên Pi).
// Key thô chỉ được in ra stdout đúng một lần để chuyển thẳng vào deploy/pi/.env;
// mọi thông báo khác đi ra stderr. Database chỉ lưu bcrypt hash, giống luồng cấp key trên admin.
async function main() {
  const machineCode = (process.env.RVM_MACHINE_CODE ?? 'RVM-01').trim();
  const { DB_HOST, DB_USER, DB_NAME } = process.env;
  if (!DB_HOST || !DB_USER || !DB_NAME) {
    throw new Error('DB_HOST, DB_USER, and DB_NAME must be set.');
  }

  const connection = await createConnection({
    host: DB_HOST,
    port: Number(process.env.DB_PORT ?? 3306),
    user: DB_USER,
    password: process.env.DB_PASSWORD ?? '',
    database: DB_NAME,
    charset: 'utf8mb4',
  });

  let transactionStarted = false;
  try {
    const apiKey = randomBytes(32).toString('base64url');
    const keyHash = await hash(apiKey, 12);
    await connection.beginTransaction();
    transactionStarted = true;
    const [machines] = await connection.execute<RowDataPacket[]>(
      "SELECT machine_id FROM machines WHERE machine_code=? AND operational_status<>'DECOMMISSIONED' FOR UPDATE",
      [machineCode],
    );
    if (!machines.length) throw new Error(`Machine ${machineCode} not found or decommissioned.`);
    const machineId = Number(machines[0].machine_id);
    const [result] = await connection.execute<ResultSetHeader>(
      'INSERT INTO machine_api_keys(machine_id,key_hash) VALUES(?,?)',
      [machineId, keyHash],
    );
    await connection.execute(
      "INSERT INTO audit_logs(user_id,action,entity_type,entity_id,detail) VALUES(NULL,'ISSUE_MACHINE_KEY','MACHINE',?,?)",
      [machineId, JSON.stringify({ keyId: result.insertId, source: 'cli' })],
    );
    await connection.commit();
    transactionStarted = false;
    console.error(`Issued key ${result.insertId} for ${machineCode} (machine_id=${machineId}).`);
    process.stdout.write(`${apiKey}\n`);
  } catch (error) {
    if (transactionStarted) await connection.rollback();
    throw error;
  } finally {
    await connection.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Machine key issue failed.');
  process.exitCode = 1;
});
