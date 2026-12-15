import test from 'node:test';
import assert from 'node:assert/strict';
import {startupFailure} from '../core/startup_diagnostics.mjs';
test('startup diagnostics reports only fixed internal codes and phases',()=>{
 assert.equal(startupFailure('R1_BINDINGS',Error('IAM_MVP_ATTESTATION_PACKAGE_REQUIRED')),'STAGING_START_FAILED phase=R1_BINDINGS code=IAM_MVP_ATTESTATION_PACKAGE_REQUIRED');
 assert.equal(startupFailure('R1_ADMIT',Object.assign(Error('secret host and SQL statement'),{code:'28P01'})),'STAGING_START_FAILED phase=R1_ADMIT code=28P01');
 assert.equal(startupFailure('R1_MODULES',Object.assign(Error('secret import path'),{code:'ERR_MODULE_NOT_FOUND'})),'STAGING_START_FAILED phase=R1_MODULES code=ERR_MODULE_NOT_FOUND');
});
test('startup diagnostics never echoes arbitrary message, code, stack or phase',()=>{
 for(const e of [Error('IAM_CUSTOMER_TOKEN'),{code:'https://secret.invalid',message:'IAM_MVP_ATTESTATION_PACKAGE_REQUIRED extra secret',stack:'private stack'},null,'SECRET_REQUIRED'])
  assert.equal(startupFailure('private path',e),'STAGING_START_FAILED phase=ENTRY code=UNCLASSIFIED');
});
