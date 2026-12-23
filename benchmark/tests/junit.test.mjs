import { deepEqual } from 'node:assert/strict'
import { test } from 'node:test'
import { parseJunit } from '../lib/junit.mjs'

test('reads passed, failed and skipped tests of nested suites', () => {
  deepEqual(parseJunit(`<testsuites><testsuite name="file"><testcase name="a &lt;b&gt;"/>
    <testcase name="c"><failure message="x > y">no</failure></testcase><testcase name="d"><skipped/></testcase>
    <testsuite name="inner"><testcase name="e"></testcase></testsuite></testsuite></testsuites>`),
  { 'file > a <b>': 'passed', 'file > c': 'failed', 'file > d': 'skipped', 'file > inner > e': 'passed' })
})

test('gives tests of the same name a number, and takes output for no test', () => {
  deepEqual(parseJunit(`<testsuite name="s"><testcase name="a"/><testcase name="a"><error/></testcase>
    <testcase name="b"><system-out><![CDATA[<testcase name="z"/>]]></system-out></testcase></testsuite>`),
  { 's > a': 'passed', 's > a #2': 'failed', 's > b': 'passed' })
})
