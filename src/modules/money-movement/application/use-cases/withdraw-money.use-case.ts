import { Money } from '../../../../common/domain/value-objects/money.value-object';
import { 
  UnitOfWorkPort, 
  TransactionEntryRecord 
} from '../ports/unit-of-work.port';
import { 
  AccountNotFoundError, 
  AccountClosedError, 
  InsufficientFundsError 
} from '../../domain/errors';

export interface WithdrawMoneyCommand {
  accountId: string;       
  userId: string;          
  amount: string;          
  description?: string;    
}


const MAX_VND = Money.fromString('999999999999999999');
const MAX_ATOMIC_ATTEMPTS = 3;

export class WithdrawMoneyUseCase {
    constructor(
        private readonly unitOfWork: UnitOfWorkPort,
    ) {}

    async execute(command: WithdrawMoneyCommand): Promise<TransactionEntryRecord> {
        const withdrawMoney = Money.fromString(command.amount, { allowZero: false });

        if (!MAX_VND.isGreaterThanOrEqual(withdrawMoney)) {
            await this.throwForFailedWithdraw(command.accountId, command.userId, withdrawMoney);
        }

        for (let attempt = 0; attempt < MAX_ATOMIC_ATTEMPTS; attempt += 1) {
            const record = await this.unitOfWork.atomicWithdraw({
                accountId: command.accountId,
                userId: command.userId,
                amount: withdrawMoney.toDecimalString(),
                description: command.description ?? null,
            });

            if (record !== null) {
                return record;
            }

            await this.throwForFailedWithdraw(command.accountId, command.userId, withdrawMoney);
        }

        throw new InsufficientFundsError();
    }

    private async throwForFailedWithdraw(
        accountId: string,
        userId: string,
        withdrawMoney: Money,
    ): Promise<void> {
        const account = await this.unitOfWork.findAccountById(accountId);

        if (!account || account.userId !== userId) {
            throw new AccountNotFoundError();
        }
        if (account.status === 'CLOSED') {
            throw new AccountClosedError();
        }

        const currentMoney = Money.fromString(account.currentBalance);
        if (!currentMoney.isGreaterThanOrEqual(withdrawMoney)) {
            throw new InsufficientFundsError();
        }
    }

}
