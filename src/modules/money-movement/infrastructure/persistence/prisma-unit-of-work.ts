import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@src/infrastructure/prisma";
import {
  AccountSnapshot,
  AtomicDepositInput,
  AtomicWithdrawInput,
  CreateTransactionEntryInput,
  CreateTransferInput,
  MoneyMovementTransactionContext,
  TransactionEntryRecord,
  TransferRecord,
  UnitOfWorkPort,
} from "../../application/ports/unit-of-work.port";


type PrismaTx = Prisma.TransactionClient;

interface RawAccountLockRow {
  id: string;
  userId: string;
  currentBalance: string;
  status: "ACTIVE" | "CLOSED";
}

interface RawTransactionEntryRow {
  id: string;
  accountId: string;
  transferId: string | null;
  transactionType: "CREDIT" | "DEBIT";
  referenceType:
    | "OPENING_DEPOSIT"
    | "CASH_DEPOSIT"
    | "CASH_WITHDRAWAL"
    | "TRANSFER_IN"
    | "TRANSFER_OUT";
  amount: string;
  balanceAfter: string;
  status: string;
  description: string | null;
  createdAt: Date;
}

@Injectable()
export class PrismaUnitOfWork implements UnitOfWorkPort {
  constructor(private readonly prisma: PrismaService) {}

  async execute<T>(
    work: (ctx: MoneyMovementTransactionContext) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      const ctx = this.buildContext(tx);
      return work(ctx);
    });
  }

  // Sổ cái ghi created_at bằng clock_timestamp() sau khi đã giữ khoá dòng tài khoản.
  // CURRENT_TIMESTAMP là lúc transaction bắt đầu, trước khi chờ khoá, nên sao kê
  // sắp theo created_at sẽ lệch với balance_after khi nhiều lệnh ghi cùng lúc.
  async atomicWithdraw(
    input: AtomicWithdrawInput,
  ): Promise<TransactionEntryRecord | null> {
    const transactionId = randomUUID();
    const rows = await this.prisma.$queryRaw<RawTransactionEntryRow[]>(
      Prisma.sql`
        WITH updated AS (
          UPDATE "bank_accounts"
          SET
            "current_balance" = ("current_balance" - ${input.amount}::numeric(18,0)),
            "updated_at" = CURRENT_TIMESTAMP
          WHERE "id" = ${input.accountId}
            AND "user_id" = ${input.userId}
            AND "status" = 'ACTIVE'::"AccountStatus"
            AND "current_balance" >= ${input.amount}::numeric(18,0)
          RETURNING "id", "current_balance"
        )
        INSERT INTO "financial_transactions" (
          "id",
          "account_id",
          "transfer_id",
          "transaction_type",
          "reference_type",
          "amount",
          "balance_after",
          "description",
          "created_at"
        )
        SELECT
          ${transactionId},
          "id",
          NULL,
          'DEBIT'::"TransactionType",
          'CASH_WITHDRAWAL'::"ReferenceType",
          ${input.amount}::numeric(18,0),
          "current_balance",
          ${input.description},
          clock_timestamp()
        FROM updated
        RETURNING
          "id",
          "account_id" AS "accountId",
          "transfer_id" AS "transferId",
          "transaction_type"::text AS "transactionType",
          "reference_type"::text AS "referenceType",
          "amount"::text AS "amount",
          "balance_after"::text AS "balanceAfter",
          "status"::text AS "status",
          "description",
          "created_at" AS "createdAt"
      `,
    );

    return rows[0] ? this.mapRawTransactionRow(rows[0]) : null;
  }

  async atomicDeposit(
    input: AtomicDepositInput,
  ): Promise<TransactionEntryRecord | null> {
    const transactionId = randomUUID();
    const rows = await this.prisma.$queryRaw<RawTransactionEntryRow[]>(
      Prisma.sql`
        WITH updated AS (
          UPDATE "bank_accounts"
          SET
            "current_balance" = ("current_balance"::numeric + ${input.amount}::numeric)::numeric(18,0),
            "updated_at" = CURRENT_TIMESTAMP
          WHERE "id" = ${input.accountId}
            AND "user_id" = ${input.userId}
            AND "status" = 'ACTIVE'::"AccountStatus"
            AND ("current_balance"::numeric + ${input.amount}::numeric) <= ${input.maxBalance}::numeric
          RETURNING "id", "current_balance"
        )
        INSERT INTO "financial_transactions" (
          "id",
          "account_id",
          "transfer_id",
          "transaction_type",
          "reference_type",
          "amount",
          "balance_after",
          "description",
          "created_at"
        )
        SELECT
          ${transactionId},
          "id",
          NULL,
          'CREDIT'::"TransactionType",
          'CASH_DEPOSIT'::"ReferenceType",
          ${input.amount}::numeric(18,0),
          "current_balance",
          ${input.description},
          clock_timestamp()
        FROM updated
        RETURNING
          "id",
          "account_id" AS "accountId",
          "transfer_id" AS "transferId",
          "transaction_type"::text AS "transactionType",
          "reference_type"::text AS "referenceType",
          "amount"::text AS "amount",
          "balance_after"::text AS "balanceAfter",
          "status"::text AS "status",
          "description",
          "created_at" AS "createdAt"
      `,
    );

    return rows[0] ? this.mapRawTransactionRow(rows[0]) : null;
  }

  async findAccountById(accountId: string): Promise<AccountSnapshot | null> {
    const acc = await this.prisma.bankAccount.findUnique({
      where: { id: accountId },
      select: {
        id: true,
        userId: true,
        currentBalance: true,
        status: true,
        accountNumber: true,
      },
    });
    if (!acc) return null;
    return {
      id: acc.id,
      userId: acc.userId,
      currentBalance: acc.currentBalance.toString(),
      status: acc.status as "ACTIVE" | "CLOSED",
      accountNumber: acc.accountNumber,
    };
  }

  private mapRawTransactionRow(
    row: RawTransactionEntryRow,
  ): TransactionEntryRecord {
    return {
      id: row.id,
      accountId: row.accountId,
      transferId: row.transferId ?? null,
      transactionType: row.transactionType,
      referenceType: row.referenceType,
      amount: String(row.amount),
      balanceAfter: String(row.balanceAfter),
      status: String(row.status),
      description: row.description ?? null,
      createdAt:
        row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    };
  }

  private buildContext(tx: PrismaTx): MoneyMovementTransactionContext {
    return {
      accounts: {
        lockForUpdate: async (
          accountId: string,
        ): Promise<AccountSnapshot | null> => {
          const rows = await tx.$queryRaw<RawAccountLockRow[]>(
            Prisma.sql`
              SELECT  
                id,
                user_id AS "userId",
                current_balance::text AS "currentBalance",
                status  
              FROM bank_accounts
              WHERE id = ${accountId}
              FOR UPDATE
            `,
          );
          return rows[0] ?? null;
        },

        findByAccountNumber: async (
          accountNumber: string,
        ): Promise<AccountSnapshot | null> => {
          const acc = await tx.bankAccount.findUnique({
            where: { accountNumber },
            select: {
              id: true,
              userId: true,
              currentBalance: true,
              status: true,
              accountNumber: true,
            },
          });
          if (!acc) return null;
          return {
            id: acc.id,
            userId: acc.userId,
            currentBalance: acc.currentBalance.toString(),
            status: acc.status as "ACTIVE" | "CLOSED",
            accountNumber: acc.accountNumber,
          };
        },

        updateBalance: async (
          accountId: string,
          newBalance: string,
        ): Promise<void> => {
          await tx.bankAccount.update({
            where: { id: accountId },
            data: { currentBalance: newBalance },
          });
        },
      },

      transactions: {
        create: async (
          input: CreateTransactionEntryInput,
        ): Promise<TransactionEntryRecord> => {
          const rows = await tx.$queryRaw<RawTransactionEntryRow[]>(
            Prisma.sql`
              INSERT INTO "financial_transactions" (
                "id",
                "account_id",
                "transfer_id",
                "transaction_type",
                "reference_type",
                "amount",
                "balance_after",
                "description",
                "created_at"
              )
              VALUES (
                ${randomUUID()},
                ${input.accountId},
                ${input.transferId ?? null},
                ${input.transactionType}::"TransactionType",
                ${input.referenceType}::"ReferenceType",
                ${input.amount}::numeric(18,0),
                ${input.balanceAfter}::numeric(18,0),
                ${input.description ?? null},
                clock_timestamp()
              )
              RETURNING
                "id",
                "account_id" AS "accountId",
                "transfer_id" AS "transferId",
                "transaction_type"::text AS "transactionType",
                "reference_type"::text AS "referenceType",
                "amount"::text AS "amount",
                "balance_after"::text AS "balanceAfter",
                "status"::text AS "status",
                "description",
                "created_at" AS "createdAt"
            `,
          );
          return this.mapRawTransactionRow(rows[0]);
        },
      },

      transfers: {
        findBySourceAndIdempotencyKey: async (
          sourceAccountId: string,
          idempotencyKey: string,
        ): Promise<TransferRecord | null> => {
          const record = await tx.transfer.findUnique({
            where: {
              uq_transfer_idempotency: {
                sourceAccountId,
                idempotencyKey,
              },
            },
          });
          return record ? ({ ...record, amount: record.amount.toString() } as TransferRecord) : null;
        },

        create: async (input: CreateTransferInput): Promise<TransferRecord> => {
          const record = await tx.transfer.create({
            data: {
              sourceAccountId: input.sourceAccountId,
              destinationAccountId: input.destinationAccountId,
              initiatedByUserId: input.initiatedByUserId,
              amount: input.amount,
              description: input.description ?? null,
              idempotencyKey: input.idempotencyKey,
            },
          });
          return { ...record, amount: record.amount.toString() } as TransferRecord;
        },
      },
    };
  }
}
