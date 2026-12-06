/**
 * @tsootr/testing: `testApp()` (the app for a test file, isolated per test), HTTP requests without a port and
 * their assertions, database helpers, the fake clock and the fakes of the other packages.
 */
export { EventFake, installFake, type TestFakes } from './fakes'
export { CookieJar, PendingRequest, TestResponse } from './request'
export { type TestApp, type TestAppOptions, testApp } from './test-app'
