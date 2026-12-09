import { Money } from '../../../../common/domain/value-objects/money.value-object';
import { ValidationError } from '../../../../common/domain/errors/common.errors';
import { 
  UnitOfWorkPort, 
  TransactionEntryRecord 
} from '../ports/unit-of-work.port';
import { 
  AccountNotFoundError, 
  AccountClosedError 
} from '../../domain/errors';

export interface DepositMoneyCommand {
  accountId: string;       
  userId: string;          
  amount: string;          
  description?: string;    
}

const MAX_VND = Money.fromString('999999999999999999');
const MAX_ATOMIC_ATTEMPTS = 3;

export class DepositMoneyUseCase {
    constructor(
        private readonly unitOfWork: UnitOfWorkPort,
    ) {}

    async execute(command: DepositMoneyCommand): Promise<TransactionEntryRecord> {
        const depositMoney = Money.fromString(command.amount, { allowZero: false });

        if (!MAX_VND.isGreaterThanOrEqual(depositMoney)) {
            await this.throwForFailedDeposit(command.accountId, command.userId, depositMoney);
        }

        for (let attempt = 0; attempt < MAX_ATOMIC_ATTEMPTS; attempt += 1) {
            const record = await this.unitOfWork.atomicDeposit({
                accountId: command.accountId,
                userId: command.userId,
                amount: depositMoney.toDecimalString(),
                description: command.description ?? null,
                maxBalance: MAX_VND.toDecimalString(),
            });

            if (record !== null) {
                return record;
            }

            await this.throwForFailedDeposit(command.accountId, command.userId, depositMoney);
        }

        throw new ValidationError([
            { field: 'amount', reason: 'amount_out_of_range' },
        ]);
    }

    private async throwForFailedDeposit(
        accountId: string,
        userId: string,
        depositMoney: Money,
    ): Promise<void> {
        const account = await this.unitOfWork.findAccountById(accountId);
        if (!account || account.userId !== userId) {
            throw new AccountNotFoundError();
        }
        if (account.status === 'CLOSED') {
            throw new AccountClosedError();
        }

        const currentMoney = Money.fromString(account.currentBalance);
        const newBalanceMoney = currentMoney.add(depositMoney);
        if (!MAX_VND.isGreaterThanOrEqual(newBalanceMoney)) {
            throw new ValidationError([
                { field: 'amount', reason: 'amount_out_of_range' },
            ]);
        }
    }
}
