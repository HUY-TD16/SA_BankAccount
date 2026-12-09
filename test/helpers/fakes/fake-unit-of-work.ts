import { 
  UnitOfWorkPort, 
  MoneyMovementTransactionContext, 
  AccountSnapshot,
  AtomicDepositInput,
  AtomicWithdrawInput,
  CreateTransactionEntryInput,
  TransferRecord,
  TransactionEntryRecord  
} from '../../../src/modules/money-movement/application/ports/unit-of-work.port';

export class FakeUnitOfWork implements UnitOfWorkPort {
    public accountsDb = new Map<string, AccountSnapshot>();
    public transfersDb = new Map<string, TransferRecord>();
    public transactionsDb = new Map<string, TransactionEntryRecord>();

    async execute<T>(
        work: (ctx: MoneyMovementTransactionContext) => Promise<T>
    ): Promise<T> {
      const ctx: MoneyMovementTransactionContext = {
        accounts: {
          lockForUpdate: async (accountId) => {
            return this.accountsDb.get(accountId) || null;
          },
          findByAccountNumber: async (accountNumber) => {
            for (const acc of this.accountsDb.values()) {
              if (acc.accountNumber === accountNumber) {
                return acc;
              }
            }
            return null;
          },
          updateBalance: async(accountId, newBalance) => {
            const acc = this.accountsDb.get(accountId);
            if (acc) {
              acc.currentBalance = newBalance;
            }
          }
        },
        transactions: {
          create: async (input) => this.insertFakeTransaction(input),
        },
        transfers: {
          findBySourceAndIdempotencyKey: async (sourceAccountId, idempotencyKey) => {
            for (const transfer of this.transfersDb.values()) {
              if (transfer.sourceAccountId === sourceAccountId && transfer.idempotencyKey === idempotencyKey) {
                return transfer;
              }
            }
            return null;
          },
          create: async (input) => {
            const record: TransferRecord = {
              ...input, 
              id: 'tf' + Math.random(),
              status: 'COMPLETED',
              createdAt: new Date(),
              description: input.description ?? null
            };
            this.transfersDb.set(record.id, record);
            return record;
          }
        }
      }

      return await work(ctx);
    }

    async atomicWithdraw(input: AtomicWithdrawInput): Promise<TransactionEntryRecord | null> {
      const acc = this.accountsDb.get(input.accountId);
      if (!acc || acc.userId !== input.userId || acc.status !== 'ACTIVE') {
        return null;
      }

      const current = BigInt(acc.currentBalance);
      const amount = BigInt(input.amount);
      if (current < amount) {
        return null;
      }

      const newBalance = (current - amount).toString();
      acc.currentBalance = newBalance;

      return this.insertFakeTransaction({
        accountId: acc.id,
        transactionType: 'DEBIT',
        referenceType: 'CASH_WITHDRAWAL',
        amount: input.amount,
        balanceAfter: newBalance,
        description: input.description,
      });
    }

    async atomicDeposit(input: AtomicDepositInput): Promise<TransactionEntryRecord | null> {
      const acc = this.accountsDb.get(input.accountId);
      if (!acc || acc.userId !== input.userId || acc.status !== 'ACTIVE') {
        return null;
      }

      const nextBalance = BigInt(acc.currentBalance) + BigInt(input.amount);
      if (nextBalance > BigInt(input.maxBalance)) {
        return null;
      }

      const newBalance = nextBalance.toString();
      acc.currentBalance = newBalance;

      return this.insertFakeTransaction({
        accountId: acc.id,
        transactionType: 'CREDIT',
        referenceType: 'CASH_DEPOSIT',
        amount: input.amount,
        balanceAfter: newBalance,
        description: input.description,
      });
    }

    async findAccountById(accountId: string): Promise<AccountSnapshot | null> {
      return this.accountsDb.get(accountId) ?? null;
    }

    private insertFakeTransaction(input: CreateTransactionEntryInput): TransactionEntryRecord {
      const record: TransactionEntryRecord = {
        ...input,
        id: 'tx-' + Math.random(),
        status: 'SUCCESS',
        createdAt: new Date(),
        transferId: input.transferId ?? null,
        description: input.description ?? null,
      };
      this.transactionsDb.set(record.id, record);
      return record;
    }
}
