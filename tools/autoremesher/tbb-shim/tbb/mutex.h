#pragma once
namespace tbb { class mutex { public: class scoped_lock { public: scoped_lock() {} explicit scoped_lock(mutex&) {} void acquire(mutex&) {} void release() {} }; void lock() {} void unlock() {} }; }
