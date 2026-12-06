export type SignInKind = 'server' | 'computer' | 'guest' | 'container'

export type SignInSession = {
	machineId: string
	kind: SignInKind
	user: string
}

export function peopleCount(sessions: readonly SignInSession[] | null | undefined): {count: number; machineIds: string[]}

export function signInsQuery(input?: {
	machines?: readonly {id: string; kind: SignInKind}[]
	run?: (machine: {id: string; kind: SignInKind}, command: string, args: readonly string[]) => Promise<string | null> | string | null
}): Promise<SignInSession[]>
