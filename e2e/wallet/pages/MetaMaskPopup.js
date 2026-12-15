import { ActionApprovalType, BaseActionType } from '@coinbase/onchaintestkit'

// Окно MetaMask: подтверждения, которые запрашивает приложение.
export class MetaMaskPopup {
    /** @param {import('@coinbase/onchaintestkit').MetaMask} metamask */
    constructor(metamask) {
        this.metamask = metamask
    }

    async approveConnection() {
        await this.metamask.handleAction(BaseActionType.CONNECT_TO_DAPP)
    }

    async approveTransaction() {
        await this.metamask.handleAction(BaseActionType.HANDLE_TRANSACTION, {
            approvalType: ActionApprovalType.APPROVE,
        })
    }
}
