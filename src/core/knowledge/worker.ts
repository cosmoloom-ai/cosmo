import { answerWith } from '../util/thread'
import { type Requests, Service } from './service'

/** The program `knowledge.js`: a thread that reads the code of the open projects. */
answerWith<Requests>(new Service())
