import { answerWith } from '../util/thread'
import { type Requests, Service } from './service'

/** The program `chats.js`: a thread that finds what was said in conversations with agents. */
answerWith<Requests>(new Service())
