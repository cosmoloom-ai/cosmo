import { MethodError } from '../control_messages'

export const invalid = (message: string): MethodError => new MethodError('invalid_params', message)
