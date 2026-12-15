// Настройки кошелька и локальной ноды для e2e с настоящим MetaMask (task_293).
//
// Один модуль читают и playwright.wallet.config.js (порт форка для webServer), и фикстура (нода,
// MetaMask): порт и сеть объявлены здесь один раз, чтобы прокси приложения и кошелёк смотрели в
// одну и ту же ноду.
import { configure } from '@coinbase/onchaintestkit'
import { mnemonicToAccount } from 'viem/accounts'
import * as dotenv from 'dotenv'

dotenv.config({ quiet: true })

export const CHAIN_ID = 42161 // Arbitrum One
export const CHAIN_NAME = 'Arbitrum'

// Порт фиксированный, а не случайный: next-сервер стартует раньше теста, и его RPC-прокси
// (/api/rpc/42161 -> ARBITRUM_RPC_URL) должен знать адрес форка заранее.
export const FORK_PORT = Number(process.env.E2E_FORK_PORT ?? 18645)
export const FORK_RPC_URL = `http://127.0.0.1:${FORK_PORT}`

// Источник состояния форка: отдельный E2E_FORK_URL или боевой ARBITRUM_RPC_URL из .env.
// Читаем до того, как webServer подменит ARBITRUM_RPC_URL на форк (подмена — только в env процесса
// сервера, сюда она не попадает).
const FORK_URL = process.env.E2E_FORK_URL || process.env.ARBITRUM_RPC_URL

// Публичная тестовая мнемоника Anvil/Hardhat: аккаунт #0 на форке получает 10 000 ETH на газ.
export const SEED_PHRASE = 'test test test test test test test test test test test junk'
export const WALLET_PASSWORD = 'PASSWORD'
export const WALLET_ADDRESS = mnemonicToAccount(SEED_PHRASE).address

export function buildWalletConfig() {
    if (!FORK_URL) {
        throw new Error('Нет RPC для форка Arbitrum: задайте E2E_FORK_URL или ARBITRUM_RPC_URL в .env')
    }
    return configure()
        .withLocalNode({
            chainId: CHAIN_ID,
            forkUrl: FORK_URL,
            port: FORK_PORT,
            // Не cancun: anvil 1.8 на форке Arbitrum под cancun отвечает на каждый eth_call
            // "Excess blob gas not set" (см. insight/relayer/fork.test.ts). Типы kit'а shanghai не
            // перечисляют, но в anvil значение уходит как есть.
            hardfork: 'shanghai',
        })
        .withMetaMask()
        .withSeedPhrase({ seedPhrase: SEED_PHRASE, password: WALLET_PASSWORD })
        // rpcUrl kit перепишет на http://localhost:<порт ноды> при настройке кошелька.
        .withNetwork({ name: CHAIN_NAME, chainId: CHAIN_ID, symbol: 'ETH', rpcUrl: FORK_RPC_URL })
        .build()
}
