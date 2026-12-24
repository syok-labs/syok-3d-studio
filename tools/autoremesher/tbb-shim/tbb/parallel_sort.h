#pragma once
#include <algorithm>
namespace tbb { template<class It> void parallel_sort(It a, It b) { std::sort(a, b); } template<class It, class C> void parallel_sort(It a, It b, C c) { std::sort(a, b, c); } }
