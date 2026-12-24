#pragma once
#include "blocked_range.h"
namespace tbb { template<class R, class F> void parallel_for(const R& r, const F& f) { f(r); } }
